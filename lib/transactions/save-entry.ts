import { createHash } from "node:crypto";
import { getAdminDb } from "@/lib/firebase/admin";
import { collections } from "@/lib/firebase/collections";
import type { Debt, InventoryItem, Loan, Transaction } from "@/types/domain";
import { entryQuestions, inventoryProductName, type EntryPlan } from "./entry-plan";

export class EntryError extends Error {}

export async function saveEntry(input: {
  uid: string; businessId: string; requestId: string; text: string; plan: EntryPlan;
}) {
  const { uid, businessId, requestId, text, plan } = input;
  if (entryQuestions(text, plan).length) throw new EntryError("Please add the missing details and review again. Nothing was saved.");
  const db = getAdminDb();
  const key = createHash("sha256").update(`${uid}:${requestId}`).digest("hex");
  const digest = createHash("sha256").update(JSON.stringify({ businessId, text, plan })).digest("hex");
  const receiptRef = db.collection("entry_receipts").doc(key);
  const now = new Date().toISOString();
  const transactions: Transaction[] = plan.actions.map((a, index) => ({
    id: `entry_${key}_${index}`, businessId, userId: uid,
    rawText: a.sourceText, notes: a.sourceText, type: a.type,
    amount: a.amount ?? 0, quantity: a.quantity,
    productName: inventoryProductName(a),
    customerName: a.customerName, customerNameNormalized: a.customerName?.trim().toLowerCase() ?? null,
    category: a.type === "stock_purchase" ? "Inventory" : "General",
    paymentMethod: a.paymentMethod, currency: "GHS, Cedis", confidence: 1,
    createdAt: now, syncStatus: "synced", source: "manual",
  }));

  return db.runTransaction(async (tx) => {
    // Read everything before writing. A receipt makes network retries and
    // concurrent submissions with the same request ID exactly-once.
    const [receipt, business] = await Promise.all([
      tx.get(receiptRef), tx.get(db.collection(collections.businesses).doc(businessId)),
    ]);
    if (!business.exists || business.data()?.ownerId !== uid) throw new EntryError("This business is not available for your account.");
    if (receipt.exists) {
      if (receipt.data()?.digest !== digest) throw new EntryError("This entry has changed. Review it again before saving.");
      return receipt.data()!.result as EntrySaveResult;
    }
    const needsInventory = transactions.some((t) => t.quantity && t.productName && ["sale", "stock_purchase"].includes(t.type));
    const needsDebts = transactions.some((t) => ["debt", "repayment"].includes(t.type));
    const needsLoans = transactions.some((t) => ["borrow_in", "borrow_out", "loan_repay_out", "loan_collect_in"].includes(t.type));
    const read = (name: string) => tx.get(db.collection(name).where("businessId", "==", businessId).limit(1001));
    const [inventorySnap, debtSnap, loanSnap] = await Promise.all([
      needsInventory ? read(collections.inventory) : null,
      needsDebts ? read(collections.debts) : null,
      needsLoans ? read(collections.loans) : null,
    ]);
    if ([inventorySnap, debtSnap, loanSnap].some((s) => s && s.size > 1000)) throw new EntryError("This business has too many records for a combined entry. Please record these actions separately.");
    const inventory = new Map<string, InventoryItem>();
    const debts = new Map<string, Debt>();
    const loans = new Map<string, Loan>();
    inventorySnap?.docs.forEach((d) => inventory.set(d.id, { ...d.data(), id: d.id } as InventoryItem));
    debtSnap?.docs.forEach((d) => debts.set(d.id, { ...d.data(), id: d.id } as Debt));
    loanSnap?.docs.forEach((d) => loans.set(d.id, { ...d.data(), id: d.id } as Loan));
    const stableId = (kind: string, label: string) => `${kind}_${createHash("sha256").update(`${businessId}:${label}`).digest("hex").slice(0, 32)}`;
    // Read deterministic IDs even for missing items so two new entries for the
    // same product/person conflict and retry rather than creating duplicates.
    const missing = new Map<string, { name: string; id: string; target: Map<string, InventoryItem> | Map<string, Debt> | Map<string, Loan> }>();
    for (const t of transactions) {
      if (t.quantity && t.productName && ["sale", "stock_purchase"].includes(t.type)) {
        const id = stableId("stock", t.productName);
        missing.set(id, { name: collections.inventory, id, target: inventory });
      }
      if (["debt", "repayment"].includes(t.type)) {
        const id = stableId("debt", t.customerNameNormalized!);
        missing.set(id, { name: collections.debts, id, target: debts });
      }
      if (["borrow_in", "borrow_out", "loan_repay_out", "loan_collect_in"].includes(t.type)) {
        const direction = ["borrow_in", "loan_repay_out"].includes(t.type) ? "taken" : "given";
        const id = stableId("loan", `${direction}:${t.customerNameNormalized}`);
        missing.set(id, { name: collections.loans, id, target: loans });
      }
    }
    for (const { name, id, target } of missing.values()) {
      const snapshot = await tx.get(db.collection(name).doc(id));
      if (snapshot.exists) (target as Map<string, unknown>).set(id, { ...snapshot.data(), id });
    }
    const changedInventory = new Set<string>(), changedDebts = new Set<string>(), changedLoans = new Set<string>();
    const normalize = (s: string | null) => s?.trim().toLowerCase() ?? "";

    for (const t of transactions) {
      if (t.quantity && t.productName && ["stock_purchase", "sale"].includes(t.type)) {
        const matches = [...inventory.values()].filter((i) => normalize(i.productName) === normalize(t.productName));
        if (matches.length > 1) throw new EntryError(`More than one inventory record matches ${t.productName}. Please resolve that before saving.`);
        const existing = matches[0];
        const nextQty = (existing?.quantity ?? 0) + (t.type === "sale" ? -t.quantity : t.quantity);
        if (nextQty < 0) throw new EntryError(`Not enough ${t.productName} in inventory. Check its opening stock or the sale quantity. Nothing was saved.`);
        const item: InventoryItem = existing ? { ...existing, quantity: nextQty, updatedAt: now } : {
          id: stableId("stock", t.productName), businessId, productName: t.productName,
          quantity: nextQty, lowStockThreshold: 5, currency: "GHS, Cedis",
          createdAt: now, updatedAt: now, syncStatus: "synced",
        };
        inventory.set(item.id, item); changedInventory.add(item.id);
      }
      if (["debt", "repayment"].includes(t.type)) {
        const matches = [...debts.values()].filter((d) => normalize(d.customerName) === t.customerNameNormalized);
        if (matches.length > 1) throw new EntryError("More than one debt record matches this customer. Please resolve it before saving.");
        const existing = matches[0];
        if (t.type === "repayment" && (!existing || existing.outstandingAmount < t.amount)) throw new EntryError("The repayment exceeds the customer's recorded debt. Please check the amount.");
        const debt: Debt = existing ? { ...existing, repaymentHistory: [...(existing.repaymentHistory ?? [])] } : {
          id: stableId("debt", t.customerNameNormalized!), businessId, customerName: t.customerNameNormalized!,
          originalAmount: 0, outstandingAmount: 0, repaymentHistory: [], status: "open",
          currency: "GHS, Cedis", createdAt: now, lastActivityAt: now, syncStatus: "synced",
        };
        if (t.type === "debt") { debt.originalAmount += t.amount; debt.outstandingAmount += t.amount; }
        else { debt.outstandingAmount -= t.amount; debt.repaymentHistory.push({ id: `repay_${t.id}`, transactionId: t.id, amount: t.amount, currency: "GHS, Cedis", createdAt: now }); }
        debt.status = debt.outstandingAmount === 0 ? "paid" : "open"; debt.lastActivityAt = now;
        debts.set(debt.id, debt); changedDebts.add(debt.id);
      }
      if (["borrow_in", "borrow_out", "loan_repay_out", "loan_collect_in"].includes(t.type)) {
        const direction = ["borrow_in", "loan_repay_out"].includes(t.type) ? "taken" : "given";
        const matches = [...loans.values()].filter((l) => l.direction === direction && normalize(l.counterpartyName) === t.customerNameNormalized);
        if (matches.length > 1) throw new EntryError("More than one loan record matches this person. Please resolve it before saving.");
        const existing = matches[0];
        const opening = ["borrow_in", "borrow_out"].includes(t.type);
        if (!opening && (!existing || existing.outstandingAmount < t.amount)) throw new EntryError("The repayment exceeds the recorded loan. Please check the amount.");
        const loan: Loan = existing ? { ...existing, repaymentHistory: [...(existing.repaymentHistory ?? [])] } : {
          id: stableId("loan", `${direction}:${t.customerNameNormalized}`), businessId, direction, counterpartyName: t.customerName,
          originalAmount: 0, outstandingAmount: 0, repaymentHistory: [], status: "open", currency: "GHS, Cedis",
          notes: t.rawText, createdAt: now, lastActivityAt: now, syncStatus: "synced",
        };
        if (opening) { loan.originalAmount += t.amount; loan.outstandingAmount += t.amount; }
        else { loan.outstandingAmount -= t.amount; loan.repaymentHistory.push({ id: `repay_${t.id}`, transactionId: t.id, amount: t.amount, createdAt: now }); }
        loan.status = loan.outstandingAmount === 0 ? "settled" : "open"; loan.lastActivityAt = now;
        loans.set(loan.id, loan); changedLoans.add(loan.id);
      }
    }
    const result: EntrySaveResult = {
      transactions,
      inventory: [...changedInventory].map((id) => inventory.get(id)!),
      debts: [...changedDebts].map((id) => debts.get(id)!),
      loans: [...changedLoans].map((id) => loans.get(id)!),
    };
    for (const t of transactions) tx.create(db.collection(collections.transactions).doc(t.id), { ...t, createdAt: new Date(t.createdAt), synced: now });
    for (const item of result.inventory) tx.set(db.collection(collections.inventory).doc(item.id), item);
    for (const debt of result.debts) tx.set(db.collection(collections.debts).doc(debt.id), debt);
    for (const loan of result.loans) tx.set(db.collection(collections.loans).doc(loan.id), loan);
    tx.create(receiptRef, { uid, businessId, digest, createdAt: now, result });
    return result;
  });
}

export interface EntrySaveResult {
  transactions: Transaction[];
  inventory: InventoryItem[];
  debts: Debt[];
  loans: Loan[];
}
