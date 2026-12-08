"use client";

import { collection, getDocs, query, where, limit } from "firebase/firestore";
import { db } from "@/lib/firebase/config";
import { collections } from "@/lib/firebase/collections";
import type { Supplier } from "@/types/domain";

/** What the business owes suppliers. Read-only; the server ledger writes these. */
export async function fetchSuppliers(businessId: string): Promise<Supplier[]> {
  if (!db) return [];
  try {
    const snap = await getDocs(query(collection(db, collections.suppliers), where("businessId", "==", businessId), limit(500)));
    return snap.docs.map((d) => ({ ...(d.data() as Supplier), id: d.id }));
  } catch {
    return [];
  }
}
