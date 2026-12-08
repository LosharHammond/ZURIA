/**
 * Financial statements from the derived journal. Pure functions: callers
 * pass in the business's transactions and records.
 */

import type { Debt, InventoryItem, Loan, Supplier, Transaction } from "@/types/domain";
import { averageCost } from "@/lib/ledger/costing";
import { ACCOUNTS, balances, journal, type AccountKey, type JournalEntry } from "./journal";

const r2 = (v: number) => Math.round(v * 100) / 100;

export interface Period { from: string; to: string }

/** Inclusive start, exclusive end, ISO strings. */
export const inPeriod = (date: string, p: Period) => date >= p.from && date < p.to;

export interface Line { key: AccountKey | string; label: string; amount: number }

export interface ProfitAndLoss {
  period: Period;
  sales: number;
  refundsToCustomers: number;
  netSales: number;
  costOfSales: number;
  grossProfit: number;
  otherIncome: number;
  expenses: Line[];
  totalExpenses: number;
  netProfit: number;
  /** Sales whose goods had no recorded cost: profit is overstated by their cost. */
  incompleteSales: number;
  taxOnSales: number;
}

const movement = (entries: JournalEntry[], key: AccountKey) =>
  r2(entries.reduce((s, e) => s + e.lines.filter((l) => l.account === key).reduce((x, l) => x + l.debit - l.credit, 0), 0));

export function profitAndLoss(transactions: Transaction[], period: Period): ProfitAndLoss {
  const entries = journal(transactions).filter((e) => inPeriod(e.date, period));
  const sales = -movement(entries, "sales");
  const refunds = movement(entries, "salesReturns");
  const costOfSales = movement(entries, "cogs");
  const otherIncome = -movement(entries, "otherIncome");
  const expenseKeys: AccountKey[] = ["goodsBought", "stockLosses", "expenses", "bills", "wages", "taxExpense"];
  const expenses = expenseKeys.map((k) => ({ key: k, label: ACCOUNTS[k].name, amount: movement(entries, k) })).filter((l) => l.amount !== 0);
  const totalExpenses = r2(expenses.reduce((s, l) => s + l.amount, 0));
  const netSales = r2(sales - refunds);
  const grossProfit = r2(netSales - costOfSales);
  return {
    period, sales: r2(sales), refundsToCustomers: refunds, netSales, costOfSales, grossProfit, otherIncome,
    expenses, totalExpenses, netProfit: r2(grossProfit + otherIncome - totalExpenses),
    incompleteSales: entries.filter((e) => e.costIncomplete).length,
    taxOnSales: r2(-movement(entries.filter((e) => e.lines.some((l) => l.account === "sales")), "taxOwed")),
  };
}

export interface BalanceSheet {
  asOf: string;
  assets: Line[];
  totalAssets: number;
  liabilities: Line[];
  totalLiabilities: number;
  equity: Line[];
  totalEquity: number;
  /** Assets − (liabilities + equity); always 0 when the books are consistent. */
  difference: number;
  warnings: string[];
}

export function balanceSheet(transactions: Transaction[], asOf: string): BalanceSheet {
  const entries = journal(transactions).filter((e) => e.date < asOf);
  const b = balances(entries);
  const pick = (type: "asset" | "liability") => (Object.keys(ACCOUNTS) as AccountKey[])
    .filter((k) => ACCOUNTS[k].type === type)
    .map((k) => ({ key: k, label: ACCOUNTS[k].name, amount: type === "asset" ? b[k] : -b[k] }))
    .filter((l) => l.amount !== 0);
  const assets = pick("asset");
  const liabilities = pick("liability");
  const incomeKeys = (Object.keys(ACCOUNTS) as AccountKey[]).filter((k) => ACCOUNTS[k].type === "income" || ACCOUNTS[k].type === "expense");
  const profitToDate = r2(-incomeKeys.reduce((s, k) => s + b[k], 0));
  const equity = [
    { key: "capital", label: ACCOUNTS.capital.name, amount: -b.capital },
    { key: "drawings", label: ACCOUNTS.drawings.name, amount: -b.drawings },
    { key: "retained", label: "Profit kept in the business", amount: profitToDate },
  ].filter((l) => l.amount !== 0);
  const totalAssets = r2(assets.reduce((s, l) => s + l.amount, 0));
  const totalLiabilities = r2(liabilities.reduce((s, l) => s + l.amount, 0));
  const totalEquity = r2(equity.reduce((s, l) => s + l.amount, 0));
  const warnings: string[] = [];
  for (const k of ["cash", "momo", "bank"] as const) {
    if (b[k] < 0) warnings.push(`${ACCOUNTS[k].name} shows ${r2(b[k]).toFixed(2)} GHS. Record the money you started with ("I had 500 cedis in my drawer") so balances are right.`);
  }
  return { asOf, assets, totalAssets, liabilities, totalLiabilities, equity, totalEquity, difference: r2(totalAssets - totalLiabilities - totalEquity), warnings };
}

export interface CashFlow {
  period: Period;
  accounts: Array<{ key: AccountKey; label: string; opening: number; moneyIn: number; moneyOut: number; closing: number }>;
  byActivity: Line[];
}

const ACTIVITY: Partial<Record<Transaction["type"], string>> = {
  sale: "Cash sales", repayment: "Customers paying debts", refund_in: "Refunds received",
  stock_purchase: "Stock bought", supplier_payment: "Suppliers paid", expense: "Expenses",
  cost: "Rent and bills", salary: "Wages", tax: "Taxes", refund_out: "Refunds given",
  borrow_in: "Loans taken", loan_repay_out: "Loans repaid", borrow_out: "Loans given",
  loan_collect_in: "Loans collected", investment: "Owner put money in", withdrawal: "Owner took money out",
};

export function cashFlow(transactions: Transaction[], period: Period): CashFlow {
  const all = journal(transactions);
  const before = balances(all.filter((e) => e.date < period.from));
  const during = all.filter((e) => inPeriod(e.date, period));
  const accounts = (["cash", "momo", "bank"] as const).map((k) => {
    const lines = during.flatMap((e) => e.lines.filter((l) => l.account === k));
    const moneyIn = r2(lines.reduce((s, l) => s + l.debit, 0));
    const moneyOut = r2(lines.reduce((s, l) => s + l.credit, 0));
    return { key: k, label: ACCOUNTS[k].name, opening: before[k], moneyIn, moneyOut, closing: r2(before[k] + moneyIn - moneyOut) };
  });
  const byTx = new Map(transactions.map((t) => [t.id, t]));
  const groups = new Map<string, number>();
  for (const e of during) {
    const net = e.lines.filter((l) => ["cash", "momo", "bank"].includes(l.account)).reduce((s, l) => s + l.debit - l.credit, 0);
    if (!net) continue;
    const label = ACTIVITY[byTx.get(e.transactionId)?.type ?? "transfer"] ?? "Other";
    groups.set(label, r2((groups.get(label) ?? 0) + net));
  }
  return { period, accounts, byActivity: [...groups].map(([label, amount]) => ({ key: label, label, amount })).sort((a, b) => b.amount - a.amount) };
}

export interface TrialBalanceRow { code: string; account: string; debit: number; credit: number }
export function trialBalance(transactions: Transaction[], asOf: string): TrialBalanceRow[] {
  const b = balances(journal(transactions).filter((e) => e.date < asOf));
  return (Object.keys(ACCOUNTS) as AccountKey[]).filter((k) => b[k] !== 0).map((k) => ({
    code: ACCOUNTS[k].code, account: ACCOUNTS[k].name, debit: b[k] > 0 ? b[k] : 0, credit: b[k] < 0 ? -b[k] : 0,
  }));
}

export interface StockRow {
  id: string; product: string; unit: string | null; quantity: number; averageCost: number | null;
  stockValue: number; sellingPrice: number | null; retailValue: number | null; uncostedQuantity: number;
  low: boolean; reorderLevel: number;
}
export function stockReport(items: InventoryItem[]): { rows: StockRow[]; totalValue: number; uncostedItems: number } {
  const rows = items.filter((i) => (i.quantity ?? 0) > 0 || (i.costedValue ?? 0) > 0).map((i) => {
    const quantity = i.quantity ?? 0;
    const avg = averageCost(i);
    const uncosted = Math.max(0, Math.round((quantity - (i.costedQuantity ?? 0)) * 1000) / 1000);
    return {
      id: i.id, product: i.productName ?? "item", unit: i.unit ?? null, quantity, averageCost: avg === null ? null : r2(avg),
      stockValue: r2(i.costedValue ?? 0), sellingPrice: i.sellingPrice ?? null,
      retailValue: i.sellingPrice ? r2(i.sellingPrice * quantity) : null, uncostedQuantity: uncosted,
      low: quantity <= i.lowStockThreshold, reorderLevel: i.lowStockThreshold,
    };
  }).sort((a, b) => a.product.localeCompare(b.product));
  return { rows, totalValue: r2(rows.reduce((s, r) => s + r.stockValue, 0)), uncostedItems: rows.filter((r) => r.uncostedQuantity > 0).length };
}

/** Profit per product from sales in the period (only where cost is known). */
export function productProfit(transactions: Transaction[], period: Period) {
  const map = new Map<string, { product: string; quantity: number; sales: number; cost: number; incomplete: boolean }>();
  for (const t of transactions) {
    if (t.deleted || !(t.type === "sale" || t.type === "debt") || !t.productName || !inPeriod(t.createdAt, period)) continue;
    const row = map.get(t.productName) ?? { product: t.productName, quantity: 0, sales: 0, cost: 0, incomplete: false };
    row.quantity += t.quantity ?? 0;
    row.sales = r2(row.sales + t.amount - (t.taxAmount ?? 0));
    row.cost = r2(row.cost + (t.cogs ?? 0));
    row.incomplete ||= !!t.cogsIncomplete || !t.entryId;
    map.set(t.productName, row);
  }
  return [...map.values()].map((r) => ({ ...r, profit: r2(r.sales - r.cost) })).sort((a, b) => b.sales - a.sales);
}

export interface Statement {
  name: string;
  kind: "customer" | "supplier";
  lines: Array<{ date: string; description: string; charge: number; payment: number; balance: number }>;
  balance: number;
}

/** A customer's or supplier's account: what was owed and paid, with a running balance. */
export function statementFor(transactions: Transaction[], name: string, kind: "customer" | "supplier"): Statement {
  const key = name.trim().toLowerCase();
  const charge = kind === "customer" ? "debt" : "credit_purchase";
  const payment = kind === "customer" ? "repayment" : "supplier_payment";
  let balance = 0;
  const lines = transactions
    .filter((t) => !t.deleted && (t.type === charge || t.type === payment) && (t.customerName ?? "").trim().toLowerCase() === key)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map((t) => {
      const c = t.type === charge ? t.amount : 0;
      const p = t.type === payment ? t.amount : 0;
      balance = r2(balance + c - p);
      const desc = [t.productName, t.quantity ? `${t.quantity}${t.unit && t.unit !== "pieces" ? ` ${t.unit}` : ""}` : null].filter(Boolean).join(" · ") || t.notes || t.rawText;
      return { date: t.createdAt, description: t.type === payment ? "Payment" : desc, charge: c, payment: p, balance };
    });
  return { name, kind, lines, balance };
}

export interface TaxSummary { period: Period; taxOnSales: number; taxPaid: number; owedAtEnd: number }
export function taxSummary(transactions: Transaction[], period: Period): TaxSummary {
  const entries = journal(transactions);
  const during = entries.filter((e) => inPeriod(e.date, period));
  const owed = (es: JournalEntry[]) => -es.reduce((s, e) => s + e.lines.filter((l) => l.account === "taxOwed").reduce((x, l) => x + l.debit - l.credit, 0), 0);
  const taxOnSales = r2(during.reduce((s, e) => s + e.lines.filter((l) => l.account === "taxOwed").reduce((x, l) => x + l.credit, 0), 0));
  const taxPaid = r2(during.reduce((s, e) => s + e.lines.filter((l) => l.account === "taxOwed").reduce((x, l) => x + l.debit, 0), 0));
  return { period, taxOnSales, taxPaid, owedAtEnd: r2(owed(entries.filter((e) => e.date < period.to))) };
}

export interface Summaries {
  receivables: Array<{ name: string; outstanding: number; since: string }>;
  payables: Array<{ name: string; outstanding: number; since: string }>;
  loansGiven: Array<{ name: string; outstanding: number }>;
  loansTaken: Array<{ name: string; outstanding: number }>;
}
export function balancesOwed(debts: Debt[], suppliers: Supplier[], loans: Loan[]): Summaries {
  return {
    receivables: debts.filter((d) => d.outstandingAmount > 0).map((d) => ({ name: d.customerName ?? "", outstanding: d.outstandingAmount, since: d.createdAt })),
    payables: suppliers.filter((s) => s.outstandingAmount > 0).map((s) => ({ name: s.supplierName, outstanding: s.outstandingAmount, since: s.createdAt })),
    loansGiven: loans.filter((l) => l.direction === "given" && l.outstandingAmount > 0).map((l) => ({ name: l.counterpartyName ?? "", outstanding: l.outstandingAmount })),
    loansTaken: loans.filter((l) => l.direction === "taken" && l.outstandingAmount > 0).map((l) => ({ name: l.counterpartyName ?? "", outstanding: l.outstandingAmount })),
  };
}

// ─── Periods ─────────────────────────────────────────────────────────────────

export type PeriodKey = "today" | "week" | "month" | "last_month" | "year" | "all";

/** Calendar periods in Ghana time (GMT, no daylight saving). */
export function periodFor(key: PeriodKey, now = new Date()): Period {
  const d = (y: number, m: number, day: number) => new Date(Date.UTC(y, m, day)).toISOString();
  const y = now.getUTCFullYear(), m = now.getUTCMonth(), day = now.getUTCDate();
  const tomorrow = d(y, m, day + 1);
  switch (key) {
    case "today": return { from: d(y, m, day), to: tomorrow };
    case "week": { const dow = (now.getUTCDay() + 6) % 7; return { from: d(y, m, day - dow), to: tomorrow }; }
    case "month": return { from: d(y, m, 1), to: tomorrow };
    case "last_month": return { from: d(y, m - 1, 1), to: d(y, m, 1) };
    case "year": return { from: d(y, 0, 1), to: tomorrow };
    case "all": return { from: "0000", to: tomorrow };
  }
}
