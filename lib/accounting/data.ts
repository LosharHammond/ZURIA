/**
 * Server-side loading of everything the books need for one business.
 * Transactions are read in full (reversed ones are kept out by the
 * journal), so balances include all history.
 */

import { getAdminDb } from "@/lib/firebase/admin";
import { collections } from "@/lib/firebase/collections";
import { toIso as iso } from "@/lib/to-iso";
import type { Business, Debt, InventoryItem, Loan, Supplier, Transaction } from "@/types/domain";

/** Upper bound per business for one report; far above a small shop's volume. */
export const MAX_REPORT_TRANSACTIONS = 25_000;

export interface Books {
  business: Business;
  transactions: Transaction[];
  inventory: InventoryItem[];
  debts: Debt[];
  loans: Loan[];
  suppliers: Supplier[];
  /** True when the business has more records than one report reads. */
  truncated: boolean;
}


export async function loadBooks(business: Business): Promise<Books> {
  const db = getAdminDb();
  const by = (name: string, max = 5000) => db.collection(name).where("businessId", "==", business.id).limit(max).get();
  const [tx, inv, debts, loans, suppliers] = await Promise.all([
    by(collections.transactions, MAX_REPORT_TRANSACTIONS + 1), by(collections.inventory), by(collections.debts),
    by(collections.loans), by(collections.suppliers),
  ]);
  const transactions = tx.docs.slice(0, MAX_REPORT_TRANSACTIONS).map((d) => {
    const data = d.data();
    return { ...(data as Transaction), id: (data.id as string) ?? d.id, createdAt: iso(data.createdAt) };
  }).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return {
    business,
    transactions,
    inventory: inv.docs.map((d) => ({ ...(d.data() as InventoryItem), id: d.id })),
    debts: debts.docs.map((d) => ({ ...(d.data() as Debt), id: d.id })),
    loans: loans.docs.map((d) => ({ ...(d.data() as Loan), id: d.id })),
    suppliers: suppliers.docs.map((d) => ({ ...(d.data() as Supplier), id: d.id })),
    truncated: tx.size > MAX_REPORT_TRANSACTIONS,
  };
}
