/**
 * Double-entry books derived from saved transactions.
 *
 * The transaction list is the single source of truth; journal lines are
 * computed from it deterministically, so every report — including history
 * recorded before this module existed — balances by construction (each
 * transaction's debits equal its credits).
 *
 * Inventory accounting:
 *  - entries saved by the current ledger (they carry `entryId`) use
 *    perpetual inventory: stock bought with a cost goes to the Stock asset,
 *    and goods sold or lost move out at average cost (`cogs`);
 *  - older entries (no `entryId`) used no cost tracking, so goods bought
 *    are booked straight to "Goods bought" (an expense) and sales carry no
 *    cost of sales. Reports flag that profit is incomplete for them.
 */

import type { PaymentMethod, Transaction } from "@/types/domain";

export type AccountType = "asset" | "liability" | "equity" | "income" | "expense";

export interface Account { code: string; name: string; type: AccountType }

export const ACCOUNTS = {
  cash:          { code: "1000", name: "Cash", type: "asset" },
  momo:          { code: "1010", name: "Mobile money", type: "asset" },
  bank:          { code: "1020", name: "Bank", type: "asset" },
  receivables:   { code: "1100", name: "Customers owe you", type: "asset" },
  loansGiven:    { code: "1150", name: "Loans you gave", type: "asset" },
  stock:         { code: "1200", name: "Stock (at cost)", type: "asset" },
  payables:      { code: "2000", name: "You owe suppliers", type: "liability" },
  loansTaken:    { code: "2100", name: "Loans you took", type: "liability" },
  taxOwed:       { code: "2200", name: "Tax owed (VAT and levies)", type: "liability" },
  capital:       { code: "3000", name: "Owner's money put in", type: "equity" },
  drawings:      { code: "3100", name: "Owner's money taken out", type: "equity" },
  sales:         { code: "4000", name: "Sales", type: "income" },
  otherIncome:   { code: "4100", name: "Other income and refunds received", type: "income" },
  salesReturns:  { code: "4900", name: "Refunds to customers", type: "income" },
  cogs:          { code: "5000", name: "Cost of goods sold", type: "expense" },
  stockLosses:   { code: "5100", name: "Stock lost, damaged or used", type: "expense" },
  goodsBought:   { code: "5200", name: "Goods bought (not tracked in stock)", type: "expense" },
  expenses:      { code: "6000", name: "General expenses", type: "expense" },
  bills:         { code: "6100", name: "Rent and bills", type: "expense" },
  wages:         { code: "6200", name: "Wages", type: "expense" },
  taxExpense:    { code: "6300", name: "Taxes and levies paid", type: "expense" },
} as const satisfies Record<string, Account>;

export type AccountKey = keyof typeof ACCOUNTS;
export const ACCOUNT_BY_CODE: Record<string, Account & { key: AccountKey }> = Object.fromEntries(
  Object.entries(ACCOUNTS).map(([key, a]) => [a.code, { ...a, key: key as AccountKey }]),
);

export interface JournalLine { account: AccountKey; debit: number; credit: number }
export interface JournalEntry {
  transactionId: string;
  date: string;
  memo: string;
  lines: JournalLine[];
  /** Profit for this entry depends on goods whose cost is unknown. */
  costIncomplete: boolean;
}

const r2 = (v: number) => Math.round(v * 100) / 100;

/** Where money moved. Entries without a stated method are treated as cash. */
export function moneyAccount(method: PaymentMethod | undefined): AccountKey {
  return method === "momo" ? "momo" : method === "bank" ? "bank" : "cash";
}

/** Journal lines for one transaction. Reversed transactions produce none. */
export function journalFor(t: Transaction): JournalEntry | null {
  if (t.deleted) return null;
  const amount = r2(t.amount ?? 0);
  const money = moneyAccount(t.paymentMethod);
  const tracked = !!t.entryId;
  const lines: JournalLine[] = [];
  const dr = (account: AccountKey, v: number) => { if (v > 0.004) lines.push({ account, debit: r2(v), credit: 0 }); };
  const cr = (account: AccountKey, v: number) => { if (v > 0.004) lines.push({ account, debit: 0, credit: r2(v) }); };
  const tax = r2(Math.min(t.taxAmount ?? 0, amount));
  const cogs = r2(t.cogs ?? 0);
  let costIncomplete = false;

  switch (t.type) {
    case "sale":
    case "debt":
      dr(t.type === "sale" ? money : "receivables", amount);
      cr("sales", amount - tax);
      cr("taxOwed", tax);
      if (cogs > 0) { dr("cogs", cogs); cr("stock", cogs); }
      // A sale with quantity but no (complete) cost of goods: profit is incomplete.
      costIncomplete = !!t.cogsIncomplete || (!tracked && t.type === "sale" && !!t.quantity);
      break;
    case "repayment": dr(money, amount); cr("receivables", amount); break;
    case "stock_purchase":
    case "credit_purchase": {
      const goesToStock = tracked && !!t.effects?.inventoryItemId;
      dr(goesToStock ? "stock" : "goodsBought", amount);
      cr(t.type === "credit_purchase" ? "payables" : money, amount);
      break;
    }
    case "supplier_payment": dr("payables", amount); cr(money, amount); break;
    case "expense": dr("expenses", amount); cr(money, amount); break;
    case "cost": dr("bills", amount); cr(money, amount); break;
    case "salary": dr("wages", amount); cr(money, amount); break;
    case "tax": dr(t.taxAccount === "liability" ? "taxOwed" : "taxExpense", amount); cr(money, amount); break;
    case "borrow_in": dr(money, amount); cr("loansTaken", amount); break;
    case "borrow_out": dr("loansGiven", amount); cr(money, amount); break;
    case "loan_repay_out": dr("loansTaken", amount); cr(money, amount); break;
    case "loan_collect_in": dr(money, amount); cr("loansGiven", amount); break;
    case "investment": dr(money, amount); cr("capital", amount); break;
    case "withdrawal": dr("drawings", amount); cr(money, amount); break;
    case "refund_out": dr("salesReturns", amount); cr(money, amount); break;
    case "refund_in": dr(money, amount); cr("otherIncome", amount); break;
    case "stock_adjustment":
      if (cogs > 0) { dr("stockLosses", cogs); cr("stock", cogs); }
      costIncomplete = !!t.cogsIncomplete;
      break;
    case "transfer":
      // Direction between accounts isn't recorded; no effect on the books.
      break;
  }
  if (!lines.length && !costIncomplete) return null;
  return { transactionId: t.id, date: t.createdAt, memo: t.notes || t.rawText || "", lines, costIncomplete };
}

export function journal(transactions: Transaction[]): JournalEntry[] {
  return transactions.map(journalFor).filter((e): e is JournalEntry => e !== null)
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** Sum of debits minus credits per account. */
export function balances(entries: JournalEntry[]): Record<AccountKey, number> {
  const out = Object.fromEntries(Object.keys(ACCOUNTS).map((k) => [k, 0])) as Record<AccountKey, number>;
  for (const e of entries) for (const l of e.lines) out[l.account] = r2(out[l.account] + l.debit - l.credit);
  return out;
}
