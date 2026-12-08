/**
 * Firestore adapter for the ledger core. Every grouped write happens inside
 * one Firestore transaction:
 *
 *   1. read the idempotency receipt and the business (ownerId check);
 *   2. read current stock, debts and loans for the business;
 *   3. compute the new records with the pure core (lib/ledger/core.ts);
 *   4. write transactions, balances and the receipt together.
 *
 * A receipt keyed by (uid, requestId) makes network retries, webhook
 * redeliveries and double-clicks apply at most once. A different requestId is
 * a new entry, even when the text is identical.
 */

import { createHash } from "node:crypto";
import type { Firestore, Transaction as FirestoreTx } from "firebase-admin/firestore";
import { getAdminDb } from "@/lib/firebase/admin";
import { toIso } from "@/lib/to-iso";
import { collections } from "@/lib/firebase/collections";
import type { Business, Debt, InventoryItem, Loan, Supplier, Transaction } from "@/types/domain";
import {
  LedgerError, applyEntry, isDebtType, isInventoryType, isLoanType, isSupplierType, loanDirection, normalizeName,
  reverseTransactions, stableId,
  type EntryContext, type EntryEffects, type LedgerAction, type LedgerState, type ReversalEffects,
} from "./core";

export const RECEIPTS = "entry_receipts";
const MAX_RECORDS = 1000;

export interface CommitInput {
  uid: string;
  businessId: string;
  requestId: string;
  actions: LedgerAction[];
  channel: EntryContext["channel"];
  /** Plain text the entry was reviewed from; stored for audit. */
  text: string;
  now?: string;
}

export type CommitResult = EntryEffects & { entryId: string; replayed: boolean };

export const receiptKey = (uid: string, requestId: string, kind: "entry" | "reverse" = "entry") =>
  createHash("sha256").update(kind === "entry" ? `${uid}:${requestId}` : `${uid}:reverse:${requestId}`).digest("hex");

/** Firestore rejects `undefined`; drop it while keeping nulls. */
export function clean<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

async function assertOwner(tx: FirestoreTx, db: Firestore, businessId: string, uid: string): Promise<Partial<Business>> {
  const business = await tx.get(db.collection(collections.businesses).doc(businessId));
  // Registered businesses store their owner in `ownerId` (types/domain.ts, register route).
  const data = business.data() as Partial<Business> | undefined;
  if (!business.exists || data?.ownerId !== uid) {
    throw new LedgerError("This business is not available for your account.", "not_owner");
  }
  return data;
}

interface Needs { inventory: Set<string>; debts: Set<string>; loans: Set<string>; suppliers: Set<string> }

/** Load the stock, debt and loan records a set of changes could touch. */
async function loadState(tx: FirestoreTx, db: Firestore, businessId: string, needs: Needs): Promise<LedgerState> {
  const state: LedgerState = { inventory: new Map(), debts: new Map(), loans: new Map(), suppliers: new Map() };
  const byBusiness = (name: string) => tx.get(db.collection(name).where("businessId", "==", businessId).limit(MAX_RECORDS + 1));
  const [inv, debts, loans, suppliers] = await Promise.all([
    needs.inventory.size ? byBusiness(collections.inventory) : null,
    needs.debts.size ? byBusiness(collections.debts) : null,
    needs.loans.size ? byBusiness(collections.loans) : null,
    needs.suppliers.size ? byBusiness(collections.suppliers) : null,
  ]);
  if ([inv, debts, loans, suppliers].some((s) => s && s.size > MAX_RECORDS)) {
    throw new LedgerError("This business has too many records for a combined entry. Please record these actions one at a time.", "too_many_records");
  }
  inv?.docs.forEach((d) => state.inventory.set(d.id, { ...(d.data() as InventoryItem), id: d.id }));
  debts?.docs.forEach((d) => state.debts.set(d.id, { ...(d.data() as Debt), id: d.id }));
  loans?.docs.forEach((d) => state.loans.set(d.id, { ...(d.data() as Loan), id: d.id }));
  suppliers?.docs.forEach((d) => state.suppliers.set(d.id, { ...(d.data() as Supplier), id: d.id }));

  // Also read the deterministic IDs a new record would use. Two concurrent
  // entries creating the same item then conflict and retry instead of
  // creating duplicate records.
  const reads: Array<Promise<void>> = [];
  const readId = (name: string, id: string, target: Map<string, unknown>) => reads.push(
    tx.get(db.collection(name).doc(id)).then((s) => { if (s.exists) target.set(id, { ...s.data(), id }); }),
  );
  needs.inventory.forEach((n) => readId(collections.inventory, stableId("stock", businessId, n), state.inventory));
  needs.debts.forEach((n) => readId(collections.debts, stableId("debt", businessId, n), state.debts));
  needs.loans.forEach((n) => readId(collections.loans, stableId("loan", businessId, n), state.loans));
  needs.suppliers.forEach((n) => readId(collections.suppliers, stableId("supplier", businessId, n), state.suppliers));
  await Promise.all(reads);
  return state;
}

function needsFor(items: Array<Pick<Transaction, "type" | "quantity" | "productName" | "customerName">>): Needs {
  const needs: Needs = { inventory: new Set(), debts: new Set(), loans: new Set(), suppliers: new Set() };
  for (const t of items) {
    if (isInventoryType(t.type) && t.quantity !== null && t.productName) needs.inventory.add(normalizeName(t.productName));
    if (isSupplierType(t.type) && t.customerName) needs.suppliers.add(normalizeName(t.customerName));
    if (isDebtType(t.type) && t.customerName) needs.debts.add(normalizeName(t.customerName));
    if (isLoanType(t.type) && t.customerName) needs.loans.add(`${loanDirection(t.type)}:${normalizeName(t.customerName)}`);
  }
  return needs;
}

function writeEffects(tx: FirestoreTx, db: Firestore, e: { inventory: InventoryItem[]; debts: Debt[]; loans: Loan[]; suppliers: Supplier[] }) {
  for (const item of e.inventory) tx.set(db.collection(collections.inventory).doc(item.id), clean(item));
  for (const debt of e.debts) tx.set(db.collection(collections.debts).doc(debt.id), clean(debt));
  for (const loan of e.loans) tx.set(db.collection(collections.loans).doc(loan.id), clean(loan));
  for (const supplier of e.suppliers ?? []) tx.set(db.collection(collections.suppliers).doc(supplier.id), clean(supplier));
}

const digestOf = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** Atomically save a reviewed entry. Replays return the original result. */
export async function commitEntry(input: CommitInput, db: Firestore = getAdminDb()): Promise<CommitResult> {
  const key = receiptKey(input.uid, input.requestId);
  const digest = digestOf({ businessId: input.businessId, actions: input.actions });
  const receiptRef = db.collection(RECEIPTS).doc(key);
  const now = input.now ?? new Date().toISOString();

  return db.runTransaction(async (tx) => {
    const receipt = await tx.get(receiptRef);
    const business = await assertOwner(tx, db, input.businessId, input.uid);
    if (receipt.exists) {
      const data = receipt.data()!;
      if (data.digest !== digest || data.businessId !== input.businessId) {
        throw new LedgerError("This entry has changed since it was reviewed. Review it again before saving.", "changed");
      }
      return { ...(data.result as EntryEffects), entryId: key, replayed: true };
    }
    const state = await loadState(tx, db, input.businessId, needsFor(input.actions));
    const effects = applyEntry(state, input.actions, {
      businessId: input.businessId, uid: input.uid, entryId: key, now,
      source: "manual", channel: input.channel, tax: business.tax ?? null,
    });
    for (const t of effects.transactions) {
      // Stored as a Firestore timestamp like every other transaction.
      tx.create(db.collection(collections.transactions).doc(t.id), { ...clean(t), createdAt: new Date(t.createdAt), synced: now });
    }
    writeEffects(tx, db, effects);
    tx.create(receiptRef, clean({
      kind: "entry", uid: input.uid, businessId: input.businessId, channel: input.channel,
      requestId: input.requestId, digest, textDigest: digestOf(input.text), text: input.text.slice(0, 4000), createdAt: now, result: effects,
    }));
    return { ...effects, entryId: key, replayed: false };
  });
}

/** Resolve an uncertain send before calling the model again. Ownership is rechecked. */
export async function replayCommittedEntry(input: { uid: string; businessId: string; requestId: string; text: string }, db: Firestore = getAdminDb()): Promise<CommitResult | null> {
  return db.runTransaction(async (tx) => {
    const receipt = await tx.get(db.collection(RECEIPTS).doc(receiptKey(input.uid, input.requestId)));
    await assertOwner(tx, db, input.businessId, input.uid);
    if (!receipt.exists) return null;
    const data = receipt.data()!;
    const matches = data.textDigest ? data.textDigest === digestOf(input.text) : data.text === input.text;
    if (data.kind !== "entry" || data.businessId !== input.businessId || !matches) {
      throw new LedgerError("That send has changed. Start a new entry.", "changed");
    }
    return { ...(data.result as EntryEffects), entryId: receiptKey(input.uid, input.requestId), replayed: true };
  });
}

export interface ReverseInput {
  uid: string;
  businessId: string;
  requestId: string;
  transactionIds: string[];
  reason?: "user_undo" | "correction";
  now?: string;
}

export type ReverseResult = ReversalEffects & { reversalId: string; replayed: boolean };

function toTransaction(id: string, data: Record<string, unknown>): Transaction {
  const created = data.createdAt as Date | { toDate?: () => Date } | string | undefined;
  return {
    ...(data as unknown as Transaction), id,
    createdAt: toIso(created),
  };
}

/** Atomically undo saved transactions; records are kept, marked deleted. */
export async function reverseEntry(input: ReverseInput, db: Firestore = getAdminDb()): Promise<ReverseResult> {
  const ids = [...new Set(input.transactionIds)];
  if (!ids.length || ids.length > 20 || ids.some((id) => !/^[\w-]{1,200}$/.test(id))) {
    throw new LedgerError("There is nothing valid to undo.", "not_found");
  }
  const key = receiptKey(input.uid, input.requestId, "reverse");
  const receiptRef = db.collection(RECEIPTS).doc(key);
  const now = input.now ?? new Date().toISOString();
  const digest = digestOf({ businessId: input.businessId, ids: [...ids].sort() });

  return db.runTransaction(async (tx) => {
    const receipt = await tx.get(receiptRef);
    await assertOwner(tx, db, input.businessId, input.uid);
    if (receipt.exists) {
      const data = receipt.data()!;
      if (data.digest !== digest) throw new LedgerError("This undo request has changed. Please try again.", "changed");
      return { ...(data.result as ReversalEffects), reversalId: key, replayed: true };
    }
    const snaps = await Promise.all(ids.map((id) => tx.get(db.collection(collections.transactions).doc(id))));
    const txns = snaps.map((s) => {
      if (!s.exists) throw new LedgerError("That entry could not be found.", "not_found");
      return toTransaction(s.id, s.data()!);
    });
    const state = await loadState(tx, db, input.businessId, needsFor(txns));
    const effects = reverseTransactions(state, txns, {
      businessId: input.businessId, now, reversalId: key, reason: input.reason ?? "user_undo",
    });
    for (const t of effects.transactions) {
      tx.update(db.collection(collections.transactions).doc(t.id), {
        deleted: true, deletedAt: now, deletedReason: t.deletedReason, reversalId: key, syncStatus: "synced",
      });
    }
    writeEffects(tx, db, effects);
    tx.create(receiptRef, clean({
      kind: "reverse", uid: input.uid, businessId: input.businessId, requestId: input.requestId,
      digest, createdAt: now, result: effects,
    }));
    return { ...effects, reversalId: key, replayed: false };
  });
}

/**
 * Read-only check of an entry against current records, used at review time
 * so the user learns about insufficient stock before pressing save. The
 * commit repeats the same checks inside its transaction.
 */
export async function previewEntry(
  input: { uid: string; businessId: string; actions: LedgerAction[]; channel: EntryContext["channel"] },
  db: Firestore = getAdminDb(),
): Promise<{ ok: true; untrackedProducts: string[] } | { ok: false; message: string }> {
  try {
    const result = await db.runTransaction(async (tx) => {
      const business = await assertOwner(tx, db, input.businessId, input.uid);
      const state = await loadState(tx, db, input.businessId, needsFor(input.actions));
      return applyEntry(state, input.actions, {
        businessId: input.businessId, uid: input.uid, entryId: "preview", now: new Date().toISOString(),
        source: "manual", channel: input.channel, tax: business.tax ?? null,
      });
    }, { readOnly: true });
    return { ok: true, untrackedProducts: result.untrackedProducts };
  } catch (error) {
    if (error instanceof LedgerError) return { ok: false, message: error.message };
    throw error;
  }
}
