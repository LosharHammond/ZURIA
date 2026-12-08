/**
 * Ledger core — pure business rules. No database or model is involved:
 * these tests exercise the exact functions the Firestore adapter calls.
 */
import {
  LedgerError, applyEntry, reverseTransactions, stableId,
  type LedgerAction, type LedgerState,
} from "@/lib/ledger/core";
import type { Debt, InventoryItem, Loan } from "@/types/domain";

const ctx = { businessId: "shop", uid: "owner", entryId: "e1", now: "2026-12-07T10:00:00.000Z", source: "manual" as const, channel: "web" as const };
const action = (a: Partial<LedgerAction>): LedgerAction => ({
  type: "sale", sourceText: "x", amount: 0, quantity: null, unit: null, productName: null,
  customerName: null, paymentMethod: "unknown", ...a,
});
const item = (id: string, productName: string, quantity: number): InventoryItem => ({
  id, businessId: "shop", productName, quantity, lowStockThreshold: 5, currency: "GHS, Cedis",
  createdAt: ctx.now, updatedAt: ctx.now, syncStatus: "synced",
});
const empty = (): LedgerState => ({ inventory: new Map(), debts: new Map(), loans: new Map(), suppliers: new Map() });
const withStock = (...items: InventoryItem[]): LedgerState => ({ ...empty(), inventory: new Map(items.map((i) => [i.id, i])) });

describe("applyEntry", () => {
  it("records stock received without a cost as quantity only, never as money", () => {
    const out = applyEntry(empty(), [
      action({ type: "stock_purchase", sourceText: "received 234 bags gari", quantity: 234, unit: "bags", productName: "gari (bags)" }),
      action({ type: "stock_purchase", sourceText: "add 45 litres oil", quantity: 45, unit: "litres", productName: "oil (litres)" }),
    ], ctx);
    expect(out.transactions.map((t) => t.amount)).toEqual([0, 0]);
    expect(out.inventory.map((i) => [i.productName, i.quantity])).toEqual([["gari (bags)", 234], ["oil (litres)", 45]]);
    expect(out.inventory[0].id).toBe(stableId("stock", "shop", "gari (bags)"));
  });

  it("reduces tracked stock on a sale and keeps the money separate from quantity", () => {
    const out = applyEntry(withStock(item("s", "Soap", 100)), [
      action({ sourceText: "sold 34 soap for 68", quantity: 34, unit: "pieces", productName: "soap", amount: 68 }),
    ], ctx);
    expect(out.transactions[0]).toMatchObject({ amount: 68, quantity: 34, effects: { inventoryItemId: "s", inventoryDelta: -34 } });
    expect(out.inventory[0].quantity).toBe(66);
  });

  it("rejects the whole batch when any sale exceeds stock — never clamps to zero", () => {
    const state = withStock(item("s", "soap", 10));
    expect(() => applyEntry(state, [
      action({ type: "stock_purchase", quantity: 5, unit: "kg", productName: "gari (kg)" }),
      action({ quantity: 34, productName: "soap", amount: 68 }),
    ], ctx)).toThrow(LedgerError);
    expect(state.inventory.get("s")!.quantity).toBe(10); // input state untouched
  });

  it("keeps incompatible units apart: a sale in bags does not reduce stock in kg", () => {
    const out = applyEntry(withStock(item("kg", "gari (kg)", 50)), [
      action({ quantity: 2, unit: "bags", productName: "gari (bags)", amount: 100 }),
    ], ctx);
    expect(out.inventory).toHaveLength(0);
    expect(out.untrackedProducts).toEqual(["gari (bags)"]);
  });

  it("rejects ambiguous duplicate stock records instead of guessing", () => {
    expect(() => applyEntry(withStock(item("a", "Soap", 5), item("b", "soap ", 5)), [
      action({ quantity: 1, productName: "soap", amount: 5 }),
    ], ctx)).toThrow(/More than one/);
  });

  it("requires money for everything except a stock receipt", () => {
    expect(() => applyEntry(empty(), [action({ type: "expense", amount: 0 })], ctx)).toThrow(/money amount/);
    expect(() => applyEntry(empty(), [action({ type: "sale", quantity: 3, productName: "soap", amount: 0 })], ctx)).toThrow(/money amount/);
  });

  it("rounds money to pesewas and rejects invalid amounts", () => {
    const out = applyEntry(empty(), [action({ type: "expense", amount: 10.005 })], ctx);
    expect(out.transactions[0].amount).toBe(10.01);
    expect(() => applyEntry(empty(), [action({ type: "expense", amount: Number.NaN })], ctx)).toThrow(LedgerError);
  });

  it("tracks customer debt and repayments, refusing overpayment", () => {
    const first = applyEntry(empty(), [action({ type: "debt", customerName: "Ama", amount: 50 })], ctx);
    const debt = first.debts[0];
    expect(debt).toMatchObject({ customerName: "ama", originalAmount: 50, outstandingAmount: 50, status: "open" });
    const state: LedgerState = { ...empty(), debts: new Map([[debt.id, debt]]) };
    const paid = applyEntry(state, [action({ type: "repayment", customerName: " AMA ", amount: 50 })], { ...ctx, entryId: "e2" });
    expect(paid.debts[0]).toMatchObject({ outstandingAmount: 0, status: "paid" });
    expect(paid.debts[0].repaymentHistory).toHaveLength(1);
    expect(() => applyEntry(state, [action({ type: "repayment", customerName: "Ama", amount: 60 })], ctx)).toThrow(/less than this repayment/);
    expect(() => applyEntry(empty(), [action({ type: "repayment", customerName: "Kofi", amount: 5 })], ctx)).toThrow(/no recorded debt/);
  });

  it("distinguishes a loan given from a loan taken and settles them", () => {
    const given = applyEntry(empty(), [action({ type: "borrow_out", customerName: "Stephen", amount: 14 })], ctx);
    expect(given.loans[0]).toMatchObject({ direction: "given", counterpartyName: "Stephen", outstandingAmount: 14 });
    const state: LedgerState = { ...empty(), loans: new Map([[given.loans[0].id, given.loans[0]]]) };
    const collected = applyEntry(state, [action({ type: "loan_collect_in", customerName: "stephen", amount: 14 })], ctx);
    expect(collected.loans[0]).toMatchObject({ outstandingAmount: 0, status: "settled" });
    expect(() => applyEntry(state, [action({ type: "loan_repay_out", customerName: "Stephen", amount: 1 })], ctx)).toThrow(/no recorded loan/);
  });
});

describe("reverseTransactions", () => {
  it("restores stock, keeps the records and marks them deleted", () => {
    const state = withStock(item("s", "soap", 100));
    const saved = applyEntry(state, [action({ quantity: 34, productName: "soap", amount: 68 })], ctx);
    const after = withStock(saved.inventory[0]);
    const undone = reverseTransactions(after, saved.transactions, { businessId: "shop", now: ctx.now, reversalId: "r", reason: "user_undo" });
    expect(undone.inventory[0].quantity).toBe(100);
    expect(undone.transactions[0]).toMatchObject({ deleted: true, deletedReason: "user_undo", reversalId: "r" });
  });

  it("refuses to undo a stock receipt whose goods were already sold", () => {
    const saved = applyEntry(empty(), [action({ type: "stock_purchase", quantity: 10, unit: "kg", productName: "gari (kg)" })], ctx);
    const soldDown = withStock({ ...saved.inventory[0], quantity: 3 });
    expect(() => reverseTransactions(soldDown, saved.transactions, { businessId: "shop", now: ctx.now, reversalId: "r", reason: "user_undo" }))
      .toThrow(/below zero/);
  });

  it("undoes a debt and its repayment in one group, newest first", () => {
    const debt = applyEntry(empty(), [action({ type: "debt", customerName: "Ama", amount: 50 })], { ...ctx, entryId: "a", now: "2026-12-07T09:00:00.000Z" });
    const s1: LedgerState = { ...empty(), debts: new Map([[debt.debts[0].id, debt.debts[0]]]) };
    const repay = applyEntry(s1, [action({ type: "repayment", customerName: "Ama", amount: 20 })], { ...ctx, entryId: "b" });
    const s2: LedgerState = { ...empty(), debts: new Map([[repay.debts[0].id, repay.debts[0]]]) };
    // Undoing only the original debt is refused: part of it was repaid.
    expect(() => reverseTransactions(s2, debt.transactions, { businessId: "shop", now: ctx.now, reversalId: "r", reason: "user_undo" })).toThrow(/Undo the repayment first/);
    const both = reverseTransactions(s2, [...debt.transactions, ...repay.transactions], { businessId: "shop", now: ctx.now, reversalId: "r", reason: "user_undo" });
    expect(both.debts[0]).toMatchObject({ originalAmount: 0, outstandingAmount: 0, repaymentHistory: [] });
  });

  it("refuses to reverse twice or across businesses", () => {
    const saved = applyEntry(empty(), [action({ type: "expense", amount: 5 })], ctx);
    expect(() => reverseTransactions(empty(), [{ ...saved.transactions[0], deleted: true }], { businessId: "shop", now: ctx.now, reversalId: "r", reason: "user_undo" })).toThrow(/already undone/);
    expect(() => reverseTransactions(empty(), saved.transactions, { businessId: "other", now: ctx.now, reversalId: "r", reason: "user_undo" })).toThrow(/not available/);
  });

  it("matches legacy rows (no recorded effects) by name", () => {
    const legacyDebt: Debt = { id: "d1", businessId: "shop", customerName: "ama", originalAmount: 30, outstandingAmount: 30, repaymentHistory: [], status: "open", currency: "GHS, Cedis", createdAt: ctx.now, lastActivityAt: ctx.now, syncStatus: "synced" };
    const legacyLoan: Loan = { id: "l1", businessId: "shop", direction: "taken", counterpartyName: "Bank", originalAmount: 100, outstandingAmount: 100, repaymentHistory: [], status: "open", currency: "GHS, Cedis", notes: "", createdAt: ctx.now, lastActivityAt: ctx.now, syncStatus: "synced" };
    const state: LedgerState = { inventory: new Map(), debts: new Map([["d1", legacyDebt]]), loans: new Map([["l1", legacyLoan]]), suppliers: new Map() };
    const base = { businessId: "shop", userId: "owner", quantity: null, productName: null, customerNameNormalized: null, category: "General", paymentMethod: "unknown" as const, currency: "GHS, Cedis" as const, notes: "", rawText: "", confidence: 1, createdAt: ctx.now, syncStatus: "synced" as const, source: "manual" as const };
    const out = reverseTransactions(state, [
      { ...base, id: "t1", type: "debt", amount: 30, customerName: "Ama" },
      { ...base, id: "t2", type: "borrow_in", amount: 100, customerName: "bank" },
    ], { businessId: "shop", now: ctx.now, reversalId: "r", reason: "user_undo" });
    expect(out.debts[0].outstandingAmount).toBe(0);
    expect(out.loans[0]).toMatchObject({ outstandingAmount: 0, status: "settled" });
  });
});

describe("reversal of costed stock and suppliers", () => {
  it("restores the cost base when a sale is undone", () => {
    const bought = applyEntry(empty(), [action({ type: "stock_purchase", quantity: 10, unit: "bags", productName: "rice (bags)", amount: 3000 })], ctx);
    const s1 = withStock(bought.inventory[0]);
    const sold = applyEntry(s1, [action({ quantity: 4, unit: "bags", productName: "rice (bags)", amount: 1600 })], { ...ctx, entryId: "e2" });
    expect(sold.transactions[0].cogs).toBe(1200);
    const undone = reverseTransactions(withStock(sold.inventory[0]), sold.transactions, { businessId: "shop", now: ctx.now, reversalId: "r", reason: "user_undo" });
    expect(undone.inventory[0]).toMatchObject({ quantity: 10, costedQuantity: 10, costedValue: 3000 });
  });

  it("undoes a credit purchase only after its payments are undone", () => {
    const bought = applyEntry(empty(), [action({ type: "credit_purchase", amount: 200, customerName: "Kofi" })], ctx);
    const s1: LedgerState = { ...empty(), suppliers: new Map([[bought.suppliers[0].id, bought.suppliers[0]]]) };
    const paid = applyEntry(s1, [action({ type: "supplier_payment", amount: 50, customerName: "Kofi" })], { ...ctx, entryId: "e2", now: "2026-12-07T11:00:00.000Z" });
    const s2: LedgerState = { ...empty(), suppliers: new Map([[paid.suppliers[0].id, paid.suppliers[0]]]) };
    expect(() => reverseTransactions(s2, bought.transactions, { businessId: "shop", now: ctx.now, reversalId: "r", reason: "user_undo" })).toThrow(/already paid/);
    const both = reverseTransactions(s2, [...bought.transactions, ...paid.transactions], { businessId: "shop", now: ctx.now, reversalId: "r", reason: "user_undo" });
    expect(both.suppliers[0]).toMatchObject({ outstandingAmount: 0, originalAmount: 0, paymentHistory: [] });
  });
});
