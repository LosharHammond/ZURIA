/**
 * Ledger core — pure, deterministic business rules for committing and
 * reversing reviewed entries. No I/O happens here: the Firestore adapter
 * (lib/ledger/firestore.ts) loads current state inside a database
 * transaction, calls these functions, and writes the returned records.
 *
 * Rules enforced here (never delegated to a language model):
 *  - money is GHS only, finite, non-negative and rounded to pesewas;
 *  - stock of a tracked product can never go below zero (sales, credit
 *    sales and losses are rejected instead of clamped);
 *  - repayments and supplier payments can never exceed what is owed;
 *  - inventory units are never converted: "gari (kg)" and "gari (bags)"
 *    are separate items;
 *  - stock is valued at weighted average cost over units whose cost is
 *    known; goods without a recorded cost make profit "incomplete" rather
 *    than being given an invented cost;
 *  - any rule failure rejects the whole entry (LedgerError) so the caller
 *    writes nothing.
 */

import { createHash } from "node:crypto";
import type {
  BusinessTaxSettings, Debt, InventoryItem, Loan, PaymentMethod, StockAdjustmentReason, Supplier,
  Transaction, TransactionType,
} from "@/types/domain";

export class LedgerError extends Error {
  constructor(message: string, readonly code: LedgerErrorCode = "rejected") {
    super(message);
    this.name = "LedgerError";
  }
}

export type LedgerErrorCode =
  | "rejected" | "not_owner" | "insufficient_stock" | "overpayment" | "ambiguous_record"
  | "changed" | "already_reversed" | "not_found" | "too_many_records";

/** A validated action, ready to commit. Produced by lib/transactions/entry-plan. */
export interface LedgerAction {
  type: TransactionType;
  /** The words from the user's message that this action came from. */
  sourceText: string;
  /** Total money in GHS. 0 only for stock movements without a stated cost. */
  amount: number;
  quantity: number | null;
  unit: string | null;
  /** Inventory key, including a unit suffix such as "gari (kg)". */
  productName: string | null;
  /** Customer, borrower/lender or supplier, depending on the type. */
  customerName: string | null;
  paymentMethod: PaymentMethod;
  /** Stock adjustments only. */
  adjustmentReason?: StockAdjustmentReason | null;
}

export interface LedgerState {
  inventory: Map<string, InventoryItem>;
  debts: Map<string, Debt>;
  loans: Map<string, Loan>;
  suppliers: Map<string, Supplier>;
}

export interface EntryContext {
  businessId: string;
  uid: string;
  entryId: string;
  now: string;
  source: Transaction["source"];
  channel: "web" | "telegram" | "whatsapp";
  tax?: BusinessTaxSettings | null;
}

export interface EntryEffects {
  transactions: Transaction[];
  inventory: InventoryItem[];
  debts: Debt[];
  loans: Loan[];
  suppliers: Supplier[];
  /** Products sold that have no stock record; their stock is not tracked. */
  untrackedProducts: string[];
}

const LOAN_TYPES: TransactionType[] = ["borrow_in", "borrow_out", "loan_repay_out", "loan_collect_in"];
const LOAN_OPENING: TransactionType[] = ["borrow_in", "borrow_out"];
const STOCK_IN: TransactionType[] = ["stock_purchase", "credit_purchase"];
/** Goods leaving stock for a customer: cash sale or credit sale. */
const STOCK_OUT_SALE: TransactionType[] = ["sale", "debt"];

export const isInventoryType = (t: TransactionType) => [...STOCK_IN, ...STOCK_OUT_SALE, "stock_adjustment"].includes(t);
export const isDebtType = (t: TransactionType) => t === "debt" || t === "repayment";
export const isLoanType = (t: TransactionType) => LOAN_TYPES.includes(t);
export const isSupplierType = (t: TransactionType) => t === "credit_purchase" || t === "supplier_payment";
export const needsPerson = (t: TransactionType) => isDebtType(t) || isLoanType(t) || isSupplierType(t);
export const loanDirection = (t: TransactionType): Loan["direction"] =>
  t === "borrow_in" || t === "loan_repay_out" ? "taken" : "given";

export const normalizeName = (value: string | null | undefined) =>
  (value ?? "").trim().replace(/\s+/g, " ").toLowerCase();

/** Round to pesewas and reject anything that is not a sensible GHS amount. */
export function money(value: number): number {
  if (!Number.isFinite(value) || value < 0 || value > 1_000_000_000) {
    throw new LedgerError("That money amount is not valid.");
  }
  return Math.round(value * 100) / 100;
}

const qty = (value: number) => Math.round(value * 1000) / 1000;
const cedis = (v: number) => `GH₵${v.toFixed(2)}`;

export function stableId(kind: "stock" | "debt" | "loan" | "supplier", businessId: string, label: string): string {
  const digest = createHash("sha256").update(`${businessId}:${label}`).digest("hex").slice(0, 32);
  return `${kind}_${digest}`;
}

function single<T>(matches: T[], what: string): T | undefined {
  if (matches.length > 1) {
    throw new LedgerError(`More than one ${what} matches. Please resolve the duplicate record before saving.`, "ambiguous_record");
  }
  return matches[0];
}

export function findInventory(state: LedgerState, productName: string): InventoryItem | undefined {
  const key = normalizeName(productName);
  return single([...state.inventory.values()].filter((i) => normalizeName(i.productName) === key), `stock record for ${productName}`);
}
export function findDebt(state: LedgerState, customer: string): Debt | undefined {
  const key = normalizeName(customer);
  return single([...state.debts.values()].filter((d) => normalizeName(d.customerName) === key), `debt record for ${customer}`);
}
export function findLoan(state: LedgerState, direction: Loan["direction"], person: string): Loan | undefined {
  const key = normalizeName(person);
  return single([...state.loans.values()].filter((l) => l.direction === direction && normalizeName(l.counterpartyName) === key), `loan record for ${person}`);
}
export function findSupplier(state: LedgerState, name: string): Supplier | undefined {
  const key = normalizeName(name);
  return single([...state.suppliers.values()].filter((s) => normalizeName(s.supplierName) === key), `supplier record for ${name}`);
}

function cloneState(state: LedgerState): LedgerState {
  return {
    inventory: new Map([...state.inventory].map(([k, v]) => [k, { ...v }])),
    debts: new Map([...state.debts].map(([k, v]) => [k, { ...v, repaymentHistory: [...(v.repaymentHistory ?? [])] }])),
    loans: new Map([...state.loans].map(([k, v]) => [k, { ...v, repaymentHistory: [...(v.repaymentHistory ?? [])] }])),
    suppliers: new Map([...(state.suppliers ?? new Map())].map(([k, v]) => [k, { ...v, paymentHistory: [...(v.paymentHistory ?? [])] }])),
  };
}

import { averageCost } from "./costing";
export { averageCost };

/**
 * Take `quantity` units out of an item. Costed units leave first at the
 * average cost; any remainder has no known cost.
 */
function takeFromStock(item: InventoryItem, quantity: number) {
  const costedQty = Math.max(0, Math.min(item.costedQuantity ?? 0, item.quantity ?? 0));
  const fromCosted = Math.min(quantity, costedQty);
  const avg = averageCost(item) ?? 0;
  const value = fromCosted === costedQty ? money(item.costedValue ?? 0) : money(fromCosted * avg);
  return { costedQuantityDelta: -qty(fromCosted), costedValueDelta: -value, cogs: value, incomplete: quantity - fromCosted > 0.0005 };
}

function validateAction(action: LedgerAction) {
  const label = action.productName ?? action.customerName ?? action.sourceText;
  if (action.amount < 0 || !Number.isFinite(action.amount)) throw new LedgerError(`The amount for ${label} is not valid.`);
  const quantityOnly = (STOCK_IN.includes(action.type) && action.type !== "credit_purchase" && action.quantity) || action.type === "stock_adjustment";
  if (action.amount === 0 && !quantityOnly) throw new LedgerError(`A money amount is needed for ${label}.`);
  if (action.type === "stock_adjustment") {
    if (!action.productName || action.quantity === null || !action.adjustmentReason) throw new LedgerError("A product, quantity and reason are needed to adjust stock.");
    if (action.amount !== 0) throw new LedgerError("A stock adjustment does not move money.");
  }
  if (action.quantity !== null && (!Number.isFinite(action.quantity) || action.quantity < 0 || (action.quantity === 0 && action.adjustmentReason !== "counted"))) {
    throw new LedgerError(`The quantity for ${label} is not valid.`);
  }
  if (isInventoryType(action.type) && action.quantity !== null && !action.productName) {
    throw new LedgerError("A product name is needed for the quantity.");
  }
  if (needsPerson(action.type) && !normalizeName(action.customerName)) {
    throw new LedgerError(action.type === "credit_purchase" || action.type === "supplier_payment"
      ? "The supplier's name is needed." : "The name of the person is needed for this debt or loan.");
  }
}

function newItem(ctx: EntryContext, productName: string, unit: string | null): InventoryItem {
  return {
    id: stableId("stock", ctx.businessId, normalizeName(productName)),
    businessId: ctx.businessId, productName: productName.trim(), quantity: 0, unit,
    costedQuantity: 0, costedValue: 0, sellingPrice: null,
    lowStockThreshold: 5, currency: "GHS, Cedis", createdAt: ctx.now, updatedAt: ctx.now, syncStatus: "synced",
  };
}

/**
 * Apply reviewed actions to the loaded state. Returns every record to write.
 * Throws LedgerError — and the caller writes nothing — if any action fails.
 */
export function applyEntry(stateIn: LedgerState, actions: LedgerAction[], ctx: EntryContext): EntryEffects {
  if (!actions.length) throw new LedgerError("There is nothing to save.");
  const state = cloneState(stateIn);
  const changed = { inventory: new Set<string>(), debts: new Set<string>(), loans: new Set<string>(), suppliers: new Set<string>() };
  const untracked = new Set<string>();
  const transactions: Transaction[] = [];
  const taxRate = ctx.tax?.registered && ctx.tax.ratePercent > 0 ? ctx.tax.ratePercent : 0;

  actions.forEach((action, index) => {
    validateAction(action);
    const amount = money(action.amount);
    const id = `entry_${ctx.entryId}_${index}`;
    const person = action.customerName?.trim().replace(/\s+/g, " ") || null;
    const effects: NonNullable<Transaction["effects"]> = {};
    const extra: Partial<Transaction> = {};

    // ── Stock ────────────────────────────────────────────────────────────────
    if (isInventoryType(action.type) && action.quantity !== null && action.productName) {
      const existing = findInventory(state, action.productName);
      const isOut = STOCK_OUT_SALE.includes(action.type);
      if (isOut && !existing) {
        untracked.add(action.productName);
        if (action.type === "sale" || action.type === "debt") extra.cogsIncomplete = true;
      } else if (action.type === "stock_adjustment" && !existing && action.adjustmentReason !== "found" && action.adjustmentReason !== "counted") {
        throw new LedgerError(`There is no stock record for ${action.productName}, so nothing can be written off.`, "not_found");
      } else {
        const item: InventoryItem = existing ? { ...existing } : newItem(ctx, action.productName, action.unit);
        const current = item.quantity ?? 0;
        let delta: number;
        if (STOCK_IN.includes(action.type)) delta = action.quantity;
        else if (isOut) delta = -action.quantity;
        else if (action.adjustmentReason === "counted") delta = qty(action.quantity - current);
        else if (action.adjustmentReason === "found") delta = action.quantity;
        else delta = -action.quantity;

        const next = qty(current + delta);
        if (next < 0) {
          throw new LedgerError(
            `Not enough ${action.productName} in stock: ${current} recorded, ${action.quantity} ${isOut ? "sold" : "taken out"}. Nothing was saved.`,
            "insufficient_stock",
          );
        }
        if (delta < 0) {
          const taken = takeFromStock(item, -delta);
          item.costedQuantity = qty((item.costedQuantity ?? 0) + taken.costedQuantityDelta);
          item.costedValue = money(Math.max(0, (item.costedValue ?? 0) + taken.costedValueDelta));
          effects.costedQuantityDelta = taken.costedQuantityDelta;
          effects.costedValueDelta = taken.costedValueDelta;
          extra.cogs = taken.cogs;
          if (taken.incomplete) extra.cogsIncomplete = true;
        } else if (delta > 0 && STOCK_IN.includes(action.type) && amount > 0) {
          // Goods received with a known cost raise the average-cost base.
          item.costedQuantity = qty((item.costedQuantity ?? 0) + delta);
          item.costedValue = money((item.costedValue ?? 0) + amount);
          effects.costedQuantityDelta = qty(delta);
          effects.costedValueDelta = amount;
        }
        item.quantity = next;
        item.unit = item.unit ?? action.unit ?? null;
        item.updatedAt = ctx.now;
        state.inventory.set(item.id, item);
        changed.inventory.add(item.id);
        effects.inventoryItemId = item.id;
        effects.inventoryDelta = delta;
        extra.stockDelta = delta;
      }
    }

    // ── Customer debts ──────────────────────────────────────────────────────
    if (isDebtType(action.type)) {
      const existing = findDebt(state, person!);
      if (action.type === "repayment" && (!existing || existing.outstandingAmount + 0.001 < amount)) {
        throw new LedgerError(
          existing ? `${person} owes ${cedis(existing.outstandingAmount)}, less than this repayment. Nothing was saved.`
            : `There is no recorded debt for ${person}. Nothing was saved.`,
          "overpayment",
        );
      }
      const debt: Debt = existing ?? {
        id: stableId("debt", ctx.businessId, normalizeName(person)), businessId: ctx.businessId,
        customerName: normalizeName(person), originalAmount: 0, outstandingAmount: 0, repaymentHistory: [],
        status: "open", currency: "GHS, Cedis", createdAt: ctx.now, lastActivityAt: ctx.now, syncStatus: "synced",
      };
      if (action.type === "debt") {
        debt.originalAmount = money(debt.originalAmount + amount);
        debt.outstandingAmount = money(debt.outstandingAmount + amount);
      } else {
        debt.outstandingAmount = money(debt.outstandingAmount - amount);
        debt.repaymentHistory = [...debt.repaymentHistory, { id: `repay_${id}`, transactionId: id, amount, currency: "GHS, Cedis", createdAt: ctx.now }];
      }
      debt.status = debt.outstandingAmount === 0 ? "paid" : "open";
      debt.lastActivityAt = ctx.now;
      state.debts.set(debt.id, debt);
      changed.debts.add(debt.id);
      effects.debtId = debt.id;
    }

    // ── Loans ───────────────────────────────────────────────────────────────
    if (isLoanType(action.type)) {
      const direction = loanDirection(action.type);
      const existing = findLoan(state, direction, person!);
      const opening = LOAN_OPENING.includes(action.type);
      if (!opening && (!existing || existing.outstandingAmount + 0.001 < amount)) {
        throw new LedgerError(
          existing ? `The loan with ${person} has ${cedis(existing.outstandingAmount)} left, less than this payment. Nothing was saved.`
            : `There is no recorded loan with ${person}. Nothing was saved.`,
          "overpayment",
        );
      }
      const loan: Loan = existing ?? {
        id: stableId("loan", ctx.businessId, `${direction}:${normalizeName(person)}`), businessId: ctx.businessId, direction,
        counterpartyName: person, originalAmount: 0, outstandingAmount: 0, repaymentHistory: [], status: "open",
        currency: "GHS, Cedis", notes: action.sourceText, createdAt: ctx.now, lastActivityAt: ctx.now, syncStatus: "synced",
      };
      if (opening) {
        loan.originalAmount = money(loan.originalAmount + amount);
        loan.outstandingAmount = money(loan.outstandingAmount + amount);
      } else {
        loan.outstandingAmount = money(loan.outstandingAmount - amount);
        loan.repaymentHistory = [...loan.repaymentHistory, { id: `repay_${id}`, transactionId: id, amount, createdAt: ctx.now }];
      }
      loan.status = loan.outstandingAmount === 0 ? "settled" : "open";
      loan.lastActivityAt = ctx.now;
      state.loans.set(loan.id, loan);
      changed.loans.add(loan.id);
      effects.loanId = loan.id;
    }

    // ── Suppliers (what the business owes) ─────────────────────────────────
    if (isSupplierType(action.type)) {
      const existing = findSupplier(state, person!);
      if (action.type === "supplier_payment" && (!existing || existing.outstandingAmount + 0.001 < amount)) {
        throw new LedgerError(
          existing ? `You owe ${person} ${cedis(existing.outstandingAmount)}, less than this payment. Nothing was saved.`
            : `There is no recorded amount owed to ${person}. Record the credit purchase first. Nothing was saved.`,
          "overpayment",
        );
      }
      const supplier: Supplier = existing ?? {
        id: stableId("supplier", ctx.businessId, normalizeName(person)), businessId: ctx.businessId,
        supplierName: person!, originalAmount: 0, outstandingAmount: 0, paymentHistory: [], status: "open",
        currency: "GHS, Cedis", createdAt: ctx.now, lastActivityAt: ctx.now, syncStatus: "synced",
      };
      if (action.type === "credit_purchase") {
        supplier.originalAmount = money(supplier.originalAmount + amount);
        supplier.outstandingAmount = money(supplier.outstandingAmount + amount);
      } else {
        supplier.outstandingAmount = money(supplier.outstandingAmount - amount);
        supplier.paymentHistory = [...supplier.paymentHistory, { id: `pay_${id}`, transactionId: id, amount, createdAt: ctx.now }];
      }
      supplier.status = supplier.outstandingAmount === 0 ? "paid" : "open";
      supplier.lastActivityAt = ctx.now;
      state.suppliers.set(supplier.id, supplier);
      changed.suppliers.add(supplier.id);
      effects.supplierId = supplier.id;
    }

    // ── Tax included in sales ───────────────────────────────────────────────
    if (taxRate && (action.type === "sale" || action.type === "debt") && amount > 0) {
      extra.taxAmount = money(amount * taxRate / (100 + taxRate));
    }
    if (action.type === "tax") extra.taxAccount = ctx.tax?.registered ? "liability" : "expense";

    transactions.push({
      id, businessId: ctx.businessId, userId: ctx.uid, entryId: ctx.entryId, channel: ctx.channel,
      rawText: action.sourceText, notes: action.sourceText, type: action.type,
      amount, quantity: action.quantity, unit: action.unit,
      productName: action.productName?.trim() || null,
      customerName: person, customerNameNormalized: person ? normalizeName(person) : null,
      category: STOCK_IN.includes(action.type) || action.type === "stock_adjustment" ? "Inventory" : "General",
      paymentMethod: action.paymentMethod, currency: "GHS, Cedis", confidence: 1,
      createdAt: ctx.now, syncStatus: "synced", source: ctx.source, effects,
      ...(action.adjustmentReason ? { adjustmentReason: action.adjustmentReason } : {}),
      ...extra,
    });
  });

  return {
    transactions,
    inventory: [...changed.inventory].map((id) => state.inventory.get(id)!),
    debts: [...changed.debts].map((id) => state.debts.get(id)!),
    loans: [...changed.loans].map((id) => state.loans.get(id)!),
    suppliers: [...changed.suppliers].map((id) => state.suppliers.get(id)!),
    untrackedProducts: [...untracked],
  };
}

export interface ReversalEffects {
  transactions: Transaction[];
  inventory: InventoryItem[];
  debts: Debt[];
  loans: Loan[];
  suppliers: Supplier[];
}

/**
 * Reverse saved transactions. Records are never deleted: each transaction
 * is marked `deleted` with a reason, and stock (including its cost base),
 * debt, loan and supplier balances are restored. Throws LedgerError
 * (nothing written) when a reversal would produce an impossible balance,
 * e.g. undoing a stock receipt whose goods were already sold.
 */
export function reverseTransactions(
  stateIn: LedgerState,
  txns: Transaction[],
  ctx: { businessId: string; now: string; reversalId: string; reason: "user_undo" | "correction" },
): ReversalEffects {
  if (!txns.length) throw new LedgerError("There is nothing to undo.", "not_found");
  const state = cloneState(stateIn);
  const changed = { inventory: new Set<string>(), debts: new Set<string>(), loans: new Set<string>(), suppliers: new Set<string>() };
  // Reverse newest first so repayments are restored before their debts.
  const suffix = (id: string) => Number(/_(\d+)$/.exec(id)?.[1] ?? 0);
  const ordered = [...txns].sort((a, b) =>
    String(b.createdAt).localeCompare(String(a.createdAt)) || suffix(b.id) - suffix(a.id));

  for (const t of ordered) {
    if (t.businessId !== ctx.businessId) throw new LedgerError("That entry is not available for this business.", "not_found");
    if (t.deleted) throw new LedgerError("That entry was already undone.", "already_reversed");
    const label = t.productName ?? t.customerName ?? "this entry";
    const amount = money(t.amount);

    // Stock: new entries record the exact item and change; legacy sales and
    // purchases are matched by name with their implied change.
    const legacyStock = !t.effects && (t.type === "sale" || t.type === "stock_purchase") && t.quantity && t.productName;
    if (t.effects?.inventoryItemId || legacyStock) {
      const recorded = t.effects?.inventoryItemId ? state.inventory.get(t.effects.inventoryItemId) : findInventory(state, t.productName!);
      if (!recorded && t.effects?.inventoryItemId) throw new LedgerError(`The stock record for ${label} is missing, so this cannot be undone automatically.`, "not_found");
      if (recorded) {
        const delta = t.effects?.inventoryDelta ?? (t.type === "sale" ? -t.quantity! : t.quantity!);
        const next = qty((recorded.quantity ?? 0) - delta);
        const costedQ = qty((recorded.costedQuantity ?? 0) - (t.effects?.costedQuantityDelta ?? 0));
        const costedV = Math.round(((recorded.costedValue ?? 0) - (t.effects?.costedValueDelta ?? 0)) * 100) / 100;
        if (next < 0 || costedQ < -0.0005 || costedV < -0.005) {
          throw new LedgerError(
            `Undoing this would leave ${label} below zero (${recorded.quantity ?? 0} in stock). Some of it was probably sold already. Nothing was changed.`,
            "insufficient_stock",
          );
        }
        state.inventory.set(recorded.id, { ...recorded, quantity: next, costedQuantity: Math.max(0, costedQ), costedValue: Math.max(0, costedV), updatedAt: ctx.now });
        changed.inventory.add(recorded.id);
      }
    }

    if (isDebtType(t.type) && t.customerName) {
      const debt = t.effects?.debtId ? state.debts.get(t.effects.debtId) : findDebt(state, t.customerName);
      if (!debt) throw new LedgerError(`The debt record for ${label} is missing, so this cannot be undone automatically.`, "not_found");
      const next = { ...debt, repaymentHistory: [...(debt.repaymentHistory ?? [])], lastActivityAt: ctx.now };
      if (t.type === "debt") {
        if (next.outstandingAmount + 0.001 < amount) throw new LedgerError(`${label} has already repaid part of this debt. Undo the repayment first. Nothing was changed.`, "overpayment");
        next.originalAmount = money(Math.max(0, next.originalAmount - amount));
        next.outstandingAmount = money(next.outstandingAmount - amount);
      } else {
        next.outstandingAmount = money(next.outstandingAmount + amount);
        next.repaymentHistory = next.repaymentHistory.filter((r) => r.transactionId !== t.id);
      }
      next.status = next.outstandingAmount === 0 ? "paid" : "open";
      state.debts.set(next.id, next);
      changed.debts.add(next.id);
    }

    if (isLoanType(t.type) && t.customerName) {
      const direction = loanDirection(t.type);
      const loan = t.effects?.loanId ? state.loans.get(t.effects.loanId) : findLoan(state, direction, t.customerName);
      if (!loan) throw new LedgerError(`The loan record for ${label} is missing, so this cannot be undone automatically.`, "not_found");
      const next = { ...loan, repaymentHistory: [...(loan.repaymentHistory ?? [])], lastActivityAt: ctx.now };
      if (LOAN_OPENING.includes(t.type)) {
        if (next.outstandingAmount + 0.001 < amount) throw new LedgerError(`Part of the loan with ${label} was already repaid. Undo that payment first. Nothing was changed.`, "overpayment");
        next.originalAmount = money(Math.max(0, next.originalAmount - amount));
        next.outstandingAmount = money(next.outstandingAmount - amount);
      } else {
        next.outstandingAmount = money(next.outstandingAmount + amount);
        next.repaymentHistory = next.repaymentHistory.filter((r) => r.transactionId !== t.id);
      }
      next.status = next.outstandingAmount === 0 ? "settled" : "open";
      state.loans.set(next.id, next);
      changed.loans.add(next.id);
    }

    if (isSupplierType(t.type) && t.customerName) {
      const supplier = t.effects?.supplierId ? state.suppliers.get(t.effects.supplierId) : findSupplier(state, t.customerName);
      if (!supplier) throw new LedgerError(`The supplier record for ${label} is missing, so this cannot be undone automatically.`, "not_found");
      const next = { ...supplier, paymentHistory: [...(supplier.paymentHistory ?? [])], lastActivityAt: ctx.now };
      if (t.type === "credit_purchase") {
        if (next.outstandingAmount + 0.001 < amount) throw new LedgerError(`Part of what you owe ${label} was already paid. Undo that payment first. Nothing was changed.`, "overpayment");
        next.originalAmount = money(Math.max(0, next.originalAmount - amount));
        next.outstandingAmount = money(next.outstandingAmount - amount);
      } else {
        next.outstandingAmount = money(next.outstandingAmount + amount);
        next.paymentHistory = next.paymentHistory.filter((p) => p.transactionId !== t.id);
      }
      next.status = next.outstandingAmount === 0 ? "paid" : "open";
      state.suppliers.set(next.id, next);
      changed.suppliers.add(next.id);
    }
  }

  return {
    transactions: txns.map((t) => ({ ...t, deleted: true, deletedAt: ctx.now, deletedReason: ctx.reason, reversalId: ctx.reversalId })),
    inventory: [...changed.inventory].map((id) => state.inventory.get(id)!),
    debts: [...changed.debts].map((id) => state.debts.get(id)!),
    loans: [...changed.loans].map((id) => state.loans.get(id)!),
    suppliers: [...changed.suppliers].map((id) => state.suppliers.get(id)!),
  };
}

/** Records shown in totals: never include reversed (deleted) transactions. */
export const isActive = (t: Pick<Transaction, "deleted">) => !t.deleted;
