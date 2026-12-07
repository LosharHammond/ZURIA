"use client";

/**
 * Read-only access to transactions from the browser. All ledger writes go
 * through /api/transactions/entry (server-side, atomic, idempotent).
 */

import { collection, getDocs, limit, orderBy, query, where } from "firebase/firestore";
import { db } from "@/lib/firebase/config";
import { collections } from "@/lib/firebase/collections";
import type { Transaction } from "@/types/domain";
import { createClientLogger } from "@/lib/observability/client-logger";

const logger = createClientLogger("services:transaction");

/** Reversed (undone) transactions stay stored for history but never count. */
const isActive = (t: Transaction) => !t.deleted;

export async function fetchTransactions(businessId: string, max = 100): Promise<Transaction[]> {
  if (!db) return [];

  const mapTxn = (data: Record<string, unknown>): Transaction => ({
    ...(data as unknown as Transaction),
    createdAt:
      (data.createdAt as { toDate?: () => Date })?.toDate?.()?.toISOString() ?? (data.createdAt as string),
    synced:
      (data.synced as { toDate?: () => Date })?.toDate?.()?.toISOString() ?? (data.synced as string),
  });

  // Try with composite index (businessId + createdAt). Falls back if index not yet deployed.
  try {
    const q = query(
      collection(db, collections.transactions),
      where("businessId", "==", businessId),
      orderBy("createdAt", "desc"),
      limit(max),
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => mapTxn(d.data())).filter(isActive);
  } catch {
    // Composite index not deployed yet — fall back without ordering
  }

  try {
    const q = query(
      collection(db, collections.transactions),
      where("businessId", "==", businessId),
      limit(max),
    );
    const snap = await getDocs(q);
    const items = snap.docs.map((d) => mapTxn(d.data())).filter(isActive);
    return items.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  } catch (err) {
    logger.error("fetchTransactions failed", { err: String(err) });
    return [];
  }
}
