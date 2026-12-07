"use client";

import {
  collection,
  getDocs,
  limit,
  orderBy,
  query,
  where,
} from "firebase/firestore";
import { db } from "@/lib/firebase/config";
import { collections } from "@/lib/firebase/collections";
import type { Loan } from "@/types/domain";
import { createClientLogger } from "@/lib/observability/client-logger";
const logger = createClientLogger("services:loan");

export async function fetchLoans(businessId: string): Promise<Loan[]> {
  if (!db) return [];

  const mapLoan = (data: Record<string, unknown>): Loan => ({
    ...(data as unknown as Loan),
    lastActivityAt:
      (data.lastActivityAt as { toDate?: () => Date })?.toDate?.()?.toISOString() ?? (data.lastActivityAt as string),
    createdAt:
      (data.createdAt as { toDate?: () => Date })?.toDate?.()?.toISOString() ?? (data.createdAt as string),
  });

  // Try with composite index. Falls back if index not yet deployed.
  try {
    const q = query(
      collection(db, collections.loans),
      where("businessId", "==", businessId),
      orderBy("lastActivityAt", "desc"),
      limit(100),
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => mapLoan(d.data()));
  } catch {
    // Composite index not deployed yet — fall back without ordering
  }

  try {
    const q = query(
      collection(db, collections.loans),
      where("businessId", "==", businessId),
      limit(100),
    );
    const snap = await getDocs(q);
    const items = snap.docs.map((d) => mapLoan(d.data()));
    return items.sort((a, b) => String(b.lastActivityAt).localeCompare(String(a.lastActivityAt)));
  } catch (err) {
    logger.error("fetchLoans failed", { err: String(err) });
    return [];
  }
}
