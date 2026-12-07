/**
 * Ledger core — pure, deterministic business rules for committing and
 * reversing reviewed entries. No I/O happens here: the Firestore adapter
 * (lib/ledger/firestore.ts) loads current state inside a database
 * transaction, calls these functions, and writes the returned records.
 *
 * Rules enforced here (never delegated to a language model):
 *  - money is GHS only, finite, positive and rounded to pesewas;
 *  - a sale of a tracked product can never take stock below zero;
 *  - repayments can never exceed what is owed;
 *  - inventory units are never converted: "gari (kg)" and "gari (bags)"
 *    are separate items;
 *  - any rule failure rejects the whole entry (LedgerError) so the caller
 *    writes nothing.
 */

import { createHash } from "node:crypto";
import type {
  Debt, InventoryItem, Loan, PaymentMethod, Transaction, TransactionType,
} from "@/types/domain";

export class LedgerError extends Error {
  constructor(message: string, readonly code: LedgerErrorCode = "rejected") {
    super(message);
    this.name = "LedgerError";
  }
}

export type LedgerErrorCode =
  | "rejected"
  | "not_owner"
  | "insufficient_stock"
  | "overpayment"
  | "ambiguous_record"
  | "changed"
  | "already_reversed"
  | "not_found"
  | "too_many_records";

/** A validated action, ready to commit. Produced by lib/transactions/entry-plan. */
export interface LedgerAction {
  type: TransactionType;
  /** The words from the user's message that this action came from. */
  sourceText: string;
  /** Total money in GHS. 0 only for stock received without a stated cost. */
  amount: number;
  quantity: number | null;
  unit: string | null;
  /** Inventory key, including a unit suffix such as "gari (kg)". */
  productName: string | null;
  customerName: string | null;
  paymentMethod: PaymentMethod;
}

export interface LedgerState {
  inventory: Map<string, InventoryItem>;
  debts: Map<string, Debt>;
  loans: Map<string, Loan>;
}

export interface EntryContext {
  businessId: string;
  uid: string;
  entryId: string;
  now: string;
  source: Transaction["source"];
  channel: "web" | "telegram" | "whatsapp";
}

export interface EntryEffects {
  transactions: Transaction[];
  inventory: InventoryItem[];
  debts: Debt[];
  loans: Loan[];
  /** Products sold that have no stock record; their stock is not tracked. */
  untrackedProducts: string[];
}

const INVENTORY_TYPES: TransactionType[] = ["sale", "stock_purchase"];
const DEBT_TYPES: TransactionType[] = ["debt", "repayment"];
const LOAN_TYPES: TransactionType[] = ["borrow_in", "borrow_out", "loan_repay_out", "loan_collect_in"];
const LOAN_OPENING: TransactionType[] = ["borrow_in", "borrow_out"];

export const isInventoryType = (t: TransactionType) => INVENTORY_TYPES.includes(t);
export const isDebtType = (t: TransactionType) => DEBT_TYPES.includes(t);
export const isLoanType = (t: TransactionType) => LOAN_TYPES.includes(t);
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

export function stableId(kind: "stock" | "debt" | "loan", businessId: string, label: string): string {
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
  return single(
    [...state.loans.values()].filter((l) => l.direction === direction && normalizeName(l.counterpartyName) === key),
    `loan record for ${person}`,
  );
}

function cloneState(state: LedgerState): LedgerState {
  return {
    inventory: new Map([...state.inventory].map(([k, v]) => [k, { ...v }])),
    debts: new Map([...state.debts].map(([k, v]) => [k, { ...v, repaymentHistory: [...(v.repaymentHistory ?? [])] }])),
    loans: new Map([...state.loans].map(([k, v]) => [k, { ...v, repaymentHistory: [...(v.repaymentHistory ?? [])] }])),
  };
}

function validateAction(action: LedgerAction) {
  const label = action.productName ?? action.customerName ?? action.sourceText;
  if (action.amount < 0 || !Number.isFinite(action.amount)) throw new LedgerError(`The amount for ${label} is not valid.`);
  if (action.amount === 0 && !(action.type === "stock_purchase" && action.quantity)) {
    throw new LedgerError(`A money amount is needed for ${label}.`);
  }
  if (action.quantity !== null && (!Number.isFinite(action.quantity) || action.quantity <= 0)) {
    throw new LedgerError(`The quantity for ${label} is not valid.`);
  }
  if (isInventoryType(action.type) && action.quantity !== null && !action.productName) {
    throw new LedgerError("A product name is needed for the quantity.");
  }
  if ((isDebtType(action.type) || isLoanType(action.type)) && !normalizeName(action.customerName)) {
    throw new LedgerError("The name of the person is needed for this debt or loan.");
  }
}

/**
 * Apply reviewed actions to the loaded state. Returns every record to write.
 * Throws LedgerError — and the caller writes nothing — if any action fails.
 */
export function applyEntry(stateIn: LedgerState, actions: LedgerAction[], ctx: EntryContext): EntryEffects {
  if (!actions.length) throw new LedgerError("There is nothing to save.");
  const state = cloneState(stateIn);
  const changedInventory = new Set<string>();
  const changedDebts = new Set<string>();
  const changedLoans = new Set<string>();
  const untracked = new Set<string>();
  const transactions: Transaction[] = [];

  actions.forEach((action, index) => {
    validateAction(action);
    const amount = money(action.amount);
    const id = `entry_${ctx.entryId}_${index}`;
    const customer = action.customerName?.trim().replace(/\s+/g, " ") || null;
    const effects: NonNullable<Transaction["effects"]> = {};

    if (isInventoryType(action.type) && action.quantity && action.productName) {
      const existing = findInventory(state, action.productName);
      if (action.type === "sale" && !existing) {
        untracked.add(action.productName);
      } else {
        const delta = action.type === "sale" ? -action.quantity : action.quantity;
        const next = qty((existing?.quantity ?? 0) + delta);
        if (next < 0) {
          throw new LedgerError(
            `Not enough ${action.productName} in stock: ${existing?.quantity ?? 0} recorded, ${action.quantity} sold. Nothing was saved.`,
            "insufficient_stock",
          );
        }
        const item: InventoryItem = existing
          ? { ...existing, quantity: next, updatedAt: ctx.now }
          : {
              id: stableId("stock", ctx.businessId, normalizeName(action.productName)),
              businessId: ctx.businessId, productName: action.productName.trim(),
              quantity: next, lowStockThreshold: 5, currency: "GHS, Cedis",
              createdAt: ctx.now, updatedAt: ctx.now, syncStatus: "synced",
            };
        state.inventory.set(item.id, item);
        changedInventory.add(item.id);
        effects.inventoryItemId = item.id;
        effects.inventoryDelta = delta;
      }
    }

    if (isDebtType(action.type)) {
      const existing = findDebt(state, customer!);
      if (action.type === "repayment" && (!existing || existing.outstandingAmount + 0.001 < amount)) {
        throw new LedgerError(
          existing
            ? `${customer} owes ${existing.outstandingAmount.toFixed(2)} GHS, less than this repayment. Nothing was saved.`
            : `There is no recorded debt for ${customer}. Nothing was saved.`,
          "overpayment",
        );
      }
      const debt: Debt = existing ?? {
        id: stableId("debt", ctx.businessId, normalizeName(customer)),
        businessId: ctx.businessId, customerName: normalizeName(customer),
        originalAmount: 0, outstandingAmount: 0, repaymentHistory: [], status: "open",
        currency: "GHS, Cedis", createdAt: ctx.now, lastActivityAt: ctx.now, syncStatus: "synced",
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
      changedDebts.add(debt.id);
      effects.debtId = debt.id;
    }

    if (isLoanType(action.type)) {
      const direction = loanDirection(action.type);
      const existing = findLoan(state, direction, customer!);
      const opening = LOAN_OPENING.includes(action.type);
      if (!opening && (!existing || existing.outstandingAmount + 0.001 < amount)) {
        throw new LedgerError(
          existing
            ? `The loan with ${customer} has ${existing.outstandingAmount.toFixed(2)} GHS left, less than this payment. Nothing was saved.`
            : `There is no recorded loan with ${customer}. Nothing was saved.`,
          "overpayment",
        );
      }
      const loan: Loan = existing ?? {
        id: stableId("loan", ctx.businessId, `${direction}:${normalizeName(customer)}`),
        businessId: ctx.businessId, direction, counterpartyName: customer,
        originalAmount: 0, outstandingAmount: 0, repaymentHistory: [], status: "open",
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
      changedLoans.add(loan.id);
      effects.loanId = loan.id;
    }

    transactions.push({
      id, businessId: ctx.businessId, userId: ctx.uid, entryId: ctx.entryId, channel: ctx.channel,
      rawText: action.sourceText, notes: action.sourceText, type: action.type,
      amount, quantity: action.quantity, unit: action.unit,
      productName: action.productName?.trim() || null,
      customerName: customer, customerNameNormalized: customer ? normalizeName(customer) : null,
      category: action.type === "stock_purchase" ? "Inventory" : "General",
      paymentMethod: action.paymentMethod, currency: "GHS, Cedis", confidence: 1,
      createdAt: ctx.now, syncStatus: "synced", source: ctx.source, effects,
    });
  });

  return {
    transactions,
    inventory: [...changedInventory].map((id) => state.inventory.get(id)!),
    debts: [...changedDebts].map((id) => state.debts.get(id)!),
    loans: [...changedLoans].map((id) => state.loans.get(id)!),
    untrackedProducts: [...untracked],
  };
}

export interface ReversalEffects {
  transactions: Transaction[];
  inventory: InventoryItem[];
  debts: Debt[];
  loans: Loan[];
}

/**
 * Reverse saved transactions. Records are never deleted: each transaction
 * is marked `deleted` with a reason, and stock, debt and loan balances are
 * restored. Throws LedgerError (nothing written) when a reversal would
 * produce an impossible balance, e.g. undoing a stock receipt whose goods
 * were already sold.
 */
export function reverseTransactions(
  stateIn: LedgerState,
  txns: Transaction[],
  ctx: { businessId: string; now: string; reversalId: string; reason: "user_undo" | "correction" },
): ReversalEffects {
  if (!txns.length) throw new LedgerError("There is nothing to undo.", "not_found");
  const state = cloneState(stateIn);
  const changedInventory = new Set<string>();
  const changedDebts = new Set<string>();
  const changedLoans = new Set<string>();
  // Reverse newest first so repayments are restored before their debts.
  const suffix = (id: string) => Number(/_(\d+)$/.exec(id)?.[1] ?? 0);
  const ordered = [...txns].sort((a, b) =>
    String(b.createdAt).localeCompare(String(a.createdAt)) || suffix(b.id) - suffix(a.id));

  for (const t of ordered) {
    if (t.businessId !== ctx.businessId) throw new LedgerError("That entry is not available for this business.", "not_found");
    if (t.deleted) throw new LedgerError("That entry was already undone.", "already_reversed");
    const label = t.productName ?? t.customerName ?? "this entry";
    const amount = money(t.amount);

    if (isInventoryType(t.type) && t.quantity && t.productName) {
      // New entries record the exact item they changed; legacy rows are matched by name.
      const recorded = t.effects ? (t.effects.inventoryItemId ? state.inventory.get(t.effects.inventoryItemId) : undefined) : findInventory(state, t.productName);
      const shouldHaveEffect = t.effects ? !!t.effects.inventoryItemId : !!recorded;
      if (shouldHaveEffect) {
        if (!recorded) throw new LedgerError(`The stock record for ${label} is missing, so this cannot be undone automatically.`, "not_found");
        const delta = t.effects?.inventoryDelta ?? (t.type === "sale" ? -t.quantity : t.quantity);
        const next = qty((recorded.quantity ?? 0) - delta);
        if (next < 0) {
          throw new LedgerError(
            `Undoing this would leave ${label} below zero (${recorded.quantity ?? 0} in stock). Some of it was probably sold already. Nothing was changed.`,
            "insufficient_stock",
          );
        }
        state.inventory.set(recorded.id, { ...recorded, quantity: next, updatedAt: ctx.now });
        changedInventory.add(recorded.id);
      }
    }

    if (isDebtType(t.type) && t.customerName) {
      const debt = t.effects?.debtId ? state.debts.get(t.effects.debtId) : findDebt(state, t.customerName);
      if (!debt) throw new LedgerError(`The debt record for ${label} is missing, so this cannot be undone automatically.`, "not_found");
      const next = { ...debt, repaymentHistory: [...(debt.repaymentHistory ?? [])], lastActivityAt: ctx.now };
      if (t.type === "debt") {
        if (next.outstandingAmount + 0.001 < amount) {
          throw new LedgerError(`${label} has already repaid part of this debt. Undo the repayment first. Nothing was changed.`, "overpayment");
        }
        next.originalAmount = money(Math.max(0, next.originalAmount - amount));
        next.outstandingAmount = money(next.outstandingAmount - amount);
      } else {
        next.outstandingAmount = money(next.outstandingAmount + amount);
        next.repaymentHistory = next.repaymentHistory.filter((r) => r.transactionId !== t.id);
      }
      next.status = next.outstandingAmount === 0 ? "paid" : "open";
      state.debts.set(next.id, next);
      changedDebts.add(next.id);
    }

    if (isLoanType(t.type) && t.customerName) {
      const direction = loanDirection(t.type);
      const loan = t.effects?.loanId ? state.loans.get(t.effects.loanId) : findLoan(state, direction, t.customerName);
      if (!loan) throw new LedgerError(`The loan record for ${label} is missing, so this cannot be undone automatically.`, "not_found");
      const next = { ...loan, repaymentHistory: [...(loan.repaymentHistory ?? [])], lastActivityAt: ctx.now };
      if (LOAN_OPENING.includes(t.type)) {
        if (next.outstandingAmount + 0.001 < amount) {
          throw new LedgerError(`Part of the loan with ${label} was already repaid. Undo that payment first. Nothing was changed.`, "overpayment");
        }
        next.originalAmount = money(Math.max(0, next.originalAmount - amount));
        next.outstandingAmount = money(next.outstandingAmount - amount);
      } else {
        next.outstandingAmount = money(next.outstandingAmount + amount);
        next.repaymentHistory = next.repaymentHistory.filter((r) => r.transactionId !== t.id);
      }
      next.status = next.outstandingAmount === 0 ? "settled" : "open";
      state.loans.set(next.id, next);
      changedLoans.add(next.id);
    }
  }

  return {
    transactions: txns.map((t) => ({
      ...t, deleted: true, deletedAt: ctx.now, deletedReason: ctx.reason, reversalId: ctx.reversalId,
    })),
    inventory: [...changedInventory].map((id) => state.inventory.get(id)!),
    debts: [...changedDebts].map((id) => state.debts.get(id)!),
    loans: [...changedLoans].map((id) => state.loans.get(id)!),
  };
}

/** Records shown in totals: never include reversed (deleted) transactions. */
export const isActive = (t: Pick<Transaction, "deleted">) => !t.deleted;
