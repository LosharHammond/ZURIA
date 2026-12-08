/**
 * Books from the ledger: run real entries through applyEntry, then check
 * the derived double-entry reports. Pure code — no database, no model.
 */
import { applyEntry, type LedgerAction, type LedgerState, type EntryContext } from "@/lib/ledger/core";
import { journal, journalFor } from "@/lib/accounting/journal";
import {
  balanceSheet, cashFlow, periodFor, productProfit, profitAndLoss, statementFor, stockReport, taxSummary, trialBalance,
} from "@/lib/accounting/reports";
import type { Transaction } from "@/types/domain";

const act = (a: Partial<LedgerAction>): LedgerAction => ({
  type: "sale", sourceText: "x", amount: 0, quantity: null, unit: null, productName: null, customerName: null, paymentMethod: "cash", ...a,
});

/** A tiny shop that keeps state between entries, like the Firestore adapter. */
function shop(tax?: EntryContext["tax"]) {
  const state: LedgerState = { inventory: new Map(), debts: new Map(), loans: new Map(), suppliers: new Map() };
  const txns: Transaction[] = [];
  let n = 0;
  const record = (actions: LedgerAction[], day = "2026-12-01") => {
    const out = applyEntry(state, actions, { businessId: "b", uid: "u", entryId: `e${++n}`, now: `${day}T10:00:00.000Z`, source: "manual", channel: "web", tax });
    out.inventory.forEach((i) => state.inventory.set(i.id, i));
    out.debts.forEach((d) => state.debts.set(d.id, d));
    out.loans.forEach((l) => state.loans.set(l.id, l));
    out.suppliers.forEach((s) => state.suppliers.set(s.id, s));
    txns.push(...out.transactions);
    return out;
  };
  return { state, txns, record };
}
const december = { from: "2026-12-01T00:00:00.000Z", to: "2027-01-01T00:00:00.000Z" };
const END = "2027-01-01T00:00:00.000Z";

it("every journal entry balances", () => {
  const s = shop({ registered: true, ratePercent: 20, label: "VAT", updatedAt: "x" });
  s.record([act({ type: "investment", amount: 1000 })]);
  s.record([act({ type: "stock_purchase", quantity: 10, unit: "bags", productName: "rice (bags)", amount: 3000 })]);
  s.record([act({ type: "credit_purchase", quantity: 20, unit: "pieces", productName: "soap", amount: 100, customerName: "Kofi Supplies" })]);
  s.record([act({ type: "sale", quantity: 2, unit: "bags", productName: "rice (bags)", amount: 840, paymentMethod: "momo" })]);
  s.record([act({ type: "debt", quantity: 5, unit: "pieces", productName: "soap", amount: 50, customerName: "Ama" })]);
  s.record([act({ type: "stock_adjustment", quantity: 1, productName: "soap", adjustmentReason: "damaged" })]);
  s.record([act({ type: "supplier_payment", amount: 60, customerName: "Kofi Supplies" })]);
  s.record([act({ type: "tax", amount: 50 })]);
  for (const e of journal(s.txns)) {
    const d = e.lines.reduce((x, l) => x + l.debit, 0), c = e.lines.reduce((x, l) => x + l.credit, 0);
    expect(Math.abs(d - c)).toBeLessThan(0.005);
  }
  const bs = balanceSheet(s.txns, END);
  expect(bs.difference).toBe(0);
  const tb = trialBalance(s.txns, END);
  expect(Math.abs(tb.reduce((x, r) => x + r.debit - r.credit, 0))).toBeLessThan(0.005);
});

it("profit uses average cost of the goods actually sold", () => {
  const s = shop();
  s.record([act({ type: "stock_purchase", quantity: 10, unit: "bags", productName: "rice (bags)", amount: 3000 })]);
  s.record([act({ type: "stock_purchase", quantity: 10, unit: "bags", productName: "rice (bags)", amount: 4000 })]); // avg 350
  s.record([act({ type: "sale", quantity: 4, unit: "bags", productName: "rice (bags)", amount: 1800 })]);
  const pnl = profitAndLoss(s.txns, december);
  expect(pnl).toMatchObject({ sales: 1800, costOfSales: 1400, grossProfit: 400, netProfit: 400, incompleteSales: 0 });
  const stock = stockReport([...s.state.inventory.values()]);
  expect(stock.rows[0]).toMatchObject({ quantity: 16, averageCost: 350, stockValue: 5600 });
  // Stock asset on the balance sheet equals the stock valuation.
  expect(balanceSheet(s.txns, END).assets.find((a) => a.key === "stock")!.amount).toBe(5600);
});

it("goods received without a cost make profit incomplete instead of inventing a cost", () => {
  const s = shop();
  s.record([act({ type: "stock_purchase", quantity: 5, unit: "bags", productName: "gari (bags)", amount: 500 })]);
  s.record([act({ type: "stock_purchase", quantity: 5, unit: "bags", productName: "gari (bags)", amount: 0 })]); // cost skipped
  s.record([act({ type: "sale", quantity: 8, unit: "bags", productName: "gari (bags)", amount: 1200 })]);
  const sale = s.txns[2];
  expect(sale).toMatchObject({ cogs: 500, cogsIncomplete: true });
  const pnl = profitAndLoss(s.txns, december);
  expect(pnl.incompleteSales).toBe(1);
  expect(stockReport([...s.state.inventory.values()]).rows[0]).toMatchObject({ quantity: 2, stockValue: 0, uncostedQuantity: 2 });
});

it("credit purchases create what you owe suppliers; payments reduce it, never below zero", () => {
  const s = shop();
  s.record([act({ type: "credit_purchase", quantity: 50, unit: "pieces", productName: "soap", amount: 250, customerName: "Kofi Supplies" })]);
  expect(() => s.record([act({ type: "supplier_payment", amount: 300, customerName: "Kofi Supplies" })])).toThrow(/less than this payment/);
  s.record([act({ type: "supplier_payment", amount: 100, customerName: "kofi supplies" })]);
  expect([...s.state.suppliers.values()][0]).toMatchObject({ outstandingAmount: 150, status: "open" });
  const bs = balanceSheet(s.txns, END);
  expect(bs.liabilities.find((l) => l.key === "payables")!.amount).toBe(150);
  expect(statementFor(s.txns, "Kofi Supplies", "supplier")).toMatchObject({ balance: 150, lines: [{ charge: 250 }, { payment: 100, balance: 150 }] });
});

it("credit sales count as sales now and as money in only when paid", () => {
  const s = shop();
  s.record([act({ type: "debt", amount: 200, customerName: "Ama" })]);
  s.record([act({ type: "repayment", amount: 50, customerName: "Ama" })], "2026-12-03");
  expect(profitAndLoss(s.txns, december).sales).toBe(200);
  const cf = cashFlow(s.txns, december);
  expect(cf.accounts.find((a) => a.key === "cash")!.moneyIn).toBe(50);
  expect(statementFor(s.txns, "ama", "customer").balance).toBe(150);
});

it("stock losses and counts move stock at cost and never below zero", () => {
  const s = shop();
  s.record([act({ type: "stock_purchase", quantity: 10, unit: "crates", productName: "eggs (crates)", amount: 500 })]);
  s.record([act({ type: "stock_adjustment", quantity: 2, productName: "eggs (crates)", adjustmentReason: "damaged" })]);
  expect(() => s.record([act({ type: "stock_adjustment", quantity: 9, productName: "eggs (crates)", adjustmentReason: "expired" })])).toThrow(/Not enough/);
  s.record([act({ type: "stock_adjustment", quantity: 6, productName: "eggs (crates)", adjustmentReason: "counted" })]);
  const item = [...s.state.inventory.values()][0];
  expect(item).toMatchObject({ quantity: 6, costedQuantity: 6, costedValue: 300 });
  const pnl = profitAndLoss(s.txns, december);
  expect(pnl.expenses.find((e) => e.key === "stockLosses")!.amount).toBe(200);
  expect(() => s.record([act({ type: "stock_adjustment", quantity: 1, productName: "bread", adjustmentReason: "damaged" })])).toThrow(/no stock record/);
});

it("splits tax out of sales for registered businesses (Ghana 20% effective rate)", () => {
  const s = shop({ registered: true, ratePercent: 20, label: "VAT, NHIL and GETFund", updatedAt: "x" });
  s.record([act({ type: "sale", amount: 120 })]);
  s.record([act({ type: "tax", amount: 15 })]);
  expect(profitAndLoss(s.txns, december)).toMatchObject({ sales: 100, taxOnSales: 20 });
  expect(taxSummary(s.txns, december)).toMatchObject({ taxOnSales: 20, taxPaid: 15, owedAtEnd: 5 });
  // Not registered: no split, tax payments are a cost.
  const plain = shop();
  plain.record([act({ type: "sale", amount: 120 })]);
  plain.record([act({ type: "tax", amount: 15 })]);
  expect(profitAndLoss(plain.txns, december)).toMatchObject({ sales: 120, netProfit: 105 });
});

it("cash, mobile money and bank are kept separate", () => {
  const s = shop();
  s.record([act({ type: "investment", amount: 500 })]);
  s.record([act({ type: "sale", amount: 100, paymentMethod: "momo" })]);
  s.record([act({ type: "expense", amount: 30, paymentMethod: "bank" })]);
  const cf = cashFlow(s.txns, december);
  expect(cf.accounts.map((a) => [a.key, a.closing])).toEqual([["cash", 500], ["momo", 100], ["bank", -30]]);
  expect(balanceSheet(s.txns, END).warnings.join(" ")).toMatch(/Bank shows -30/);
});

it("older entries (before cost tracking) still produce balanced books", () => {
  const legacy = (p: Partial<Transaction>): Transaction => ({ id: Math.random().toString(), businessId: "b", userId: "u", type: "sale", amount: 0, quantity: null, productName: null, customerName: null, customerNameNormalized: null, category: "", paymentMethod: "unknown", currency: "GHS, Cedis", notes: "", rawText: "", confidence: 1, createdAt: "2026-12-02T00:00:00.000Z", syncStatus: "synced", source: "manual", ...p });
  const txns = [
    legacy({ type: "stock_purchase", amount: 300, quantity: 10, productName: "rice" }),
    legacy({ type: "sale", amount: 120, quantity: 2, productName: "rice" }),
    legacy({ type: "expense", amount: 20, deleted: true }),
  ];
  expect(journalFor(txns[0])!.lines.map((l) => l.account)).toEqual(["goodsBought", "cash"]);
  const pnl = profitAndLoss(txns, december);
  expect(pnl).toMatchObject({ sales: 120, totalExpenses: 300, incompleteSales: 1 });
  expect(balanceSheet(txns, END).difference).toBe(0);
});

it("profit per product and periods", () => {
  const s = shop();
  s.record([act({ type: "stock_purchase", quantity: 10, unit: "pieces", productName: "soap", amount: 50 })]);
  s.record([act({ type: "sale", quantity: 4, unit: "pieces", productName: "soap", amount: 40 })]);
  expect(productProfit(s.txns, december)).toEqual([{ product: "soap", quantity: 4, sales: 40, cost: 20, profit: 20, incomplete: false }]);
  expect(periodFor("last_month", new Date("2026-12-08T10:00:00Z"))).toEqual({ from: "2026-11-01T00:00:00.000Z", to: "2026-12-01T00:00:00.000Z" });
});

import { fmtAccounts, fmtBalanceSheet, fmtProfit, fmtSuppliers } from "@/lib/conversation/books-format";

it("chat statements quote only figures from the books", () => {
  const s = shop();
  const today = new Date().toISOString().slice(0, 10);
  s.record([act({ type: "investment", amount: 500 })], today);
  s.record([act({ type: "credit_purchase", quantity: 10, unit: "pieces", productName: "soap", amount: 50, customerName: "Kofi" })], today);
  s.record([act({ type: "sale", quantity: 4, unit: "pieces", productName: "soap", amount: 40, paymentMethod: "momo" })], today);
  const books = { business: { id: "b", name: "Ama_Shop*" } as never, transactions: s.txns, inventory: [...s.state.inventory.values()], debts: [], loans: [], suppliers: [...s.state.suppliers.values()], truncated: false };
  expect(fmtProfit(books)).toMatch(/Gross profit: GH₵20(\.00)?/);
  expect(fmtProfit(books)).toContain("AmaShop"); // Markdown characters stripped
  expect(fmtBalanceSheet(books)).toMatch(/You owe suppliers: GH₵50(\.00)?/);
  expect(fmtAccounts(books)).toMatch(/Mobile money: GH₵40(\.00)?/);
  expect(fmtSuppliers(books)).toMatch(/Kofi: GH₵50(\.00)?/);
});
