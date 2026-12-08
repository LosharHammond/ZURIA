import { getAdminDb } from "@/lib/firebase/admin";
import { collections } from "@/lib/firebase/collections";
import type { EntryBusinessContext } from "./business-context";
import { toIso } from "@/lib/to-iso";

/** Call after ownership verification. Every query is scoped to that business. */
export async function loadEntryContext(businessId: string): Promise<EntryBusinessContext> {
  const db = getAdminDb();
  const read = (name: string, count: number) => db.collection(name).where("businessId", "==", businessId).limit(count + 1).get();
  const [stock, debts, loans, suppliers, history] = await Promise.all([
    read(collections.inventory, 100), read(collections.debts, 50), read(collections.loans, 50), read(collections.suppliers, 50),
    db.collection(collections.transactions).where("businessId", "==", businessId).orderBy("createdAt", "desc").limit(100).get(),
  ]);
  // Do not infer uniqueness from an incomplete catalogue.
  const products = stock.docs.length > 100 ? [] : stock.docs.flatMap((doc) => {
    const item = doc.data();
    if (typeof item.productName !== "string" || !item.productName.trim()) return [];
    const suffix = item.productName.match(/\(([^)]+)\)\s*$/)?.[1];
    return [{ name: item.productName.slice(0, 120), unit: typeof item.unit === "string" ? item.unit : suffix ?? null,
      sellingPrice: typeof item.sellingPrice === "number" && Number.isFinite(item.sellingPrice) && item.sellingPrice > 0 ? item.sellingPrice : null }];
  });
  // Learn only from the atomic ledger, not legacy AI rows that may have
  // mistaken a quantity for money before entry receipts were introduced.
  const recent = history.docs.map((doc) => doc.data()).filter((item) => !item.deleted && typeof item.entryId === "string" && item.entryId.length > 0 && ["sale", "debt"].includes(item.type)
    && typeof item.productName === "string" && typeof item.quantity === "number" && item.quantity > 0
    && typeof item.amount === "number" && item.amount > 0 && Number.isFinite(item.amount / item.quantity))
    .sort((a, b) => toIso(b.createdAt).localeCompare(toIso(a.createdAt)));
  const key = (name: string, unit: unknown) => `${name.toLowerCase().trim()}|${typeof unit === "string" ? unit.toLowerCase() : ""}`;
  const lastPrice = new Map<string, number>();
  for (const item of recent) {
    const itemKey = key(item.productName, item.unit);
    const price = Math.round(item.amount / item.quantity * 100) / 100;
    if (price > 0 && price <= 1_000_000_000 && !lastPrice.has(itemKey)) lastPrice.set(itemKey, price);
  }
  for (const product of products) {
    if (product.sellingPrice === null) product.sellingPrice = lastPrice.get(key(product.name, product.unit)) ?? null;
  }
  if (stock.docs.length <= 100) for (const item of recent) {
    if (products.length >= 100) break;
    const unit = typeof item.unit === "string" ? item.unit : null;
    if (!products.some((p) => key(p.name, p.unit) === key(item.productName, unit))) {
      products.push({ name: item.productName.slice(0, 120), unit, sellingPrice: lastPrice.get(key(item.productName, unit)) ?? null });
    }
  }
  const people = [...new Set([debts, loans, suppliers].flatMap((snap) => snap.docs.length > 50 ? [] : snap.docs.flatMap((doc) => {
    const item = doc.data();
    const name = item.customerName ?? item.counterpartyName ?? item.supplierName;
    return typeof name === "string" && name.trim() ? [name.slice(0, 120)] : [];
  })))];
  return { products, people };
}
