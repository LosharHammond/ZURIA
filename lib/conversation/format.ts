/**
 * Chat replies for the shared record → review → save flow. Plain text with
 * *bold* that renders on both WhatsApp and Telegram (legacy Markdown).
 * Owner-written words are stripped of Markdown control characters so a
 * product name can never break message delivery.
 */

import { formatMoney } from "@/lib/utils";
import type { EntryReview, ReviewedAction } from "@/lib/transactions/entry-plan";
import type { InventoryItem, Transaction, TransactionType } from "@/types/domain";

/** Remove Markdown control characters from owner-written text. */
export const safe = (text: string) => text.replace(/[*_`[\]]/g, "").trim();

const VERB: Record<TransactionType, string> = {
  sale: "Sale", expense: "Expense", debt: "Owes you", repayment: "Paid you back",
  stock_purchase: "Stock in", cost: "Bill", salary: "Wages", tax: "Tax",
  borrow_in: "You borrowed", borrow_out: "You lent", loan_repay_out: "You repaid a loan",
  loan_collect_in: "Loan money back", investment: "Money put in", withdrawal: "Money taken out",
  refund_out: "Refund given", refund_in: "Refund received", transfer: "Money moved",
  credit_purchase: "Bought on credit", supplier_payment: "Paid supplier", stock_adjustment: "Stock change",
};

export function quantityText(quantity: number | null, unit: string | null): string | null {
  if (quantity === null) return null;
  if (!unit) return `${quantity} (unit needed)`;
  return unit === "pieces" ? `${quantity} pcs` : `${quantity} ${unit}`;
}

/** One line per action: what, how many, how much. */
export function actionLine(a: ReviewedAction, index: number): string {
  const what = safe(a.productName ?? a.customerName ?? a.sourceText);
  const parts = [`${index + 1}. *${VERB[a.type]}* — ${what}`];
  const q = quantityText(a.quantity, a.unit);
  if (q) parts.push(`qty ${q}`);
  if (a.type === "stock_adjustment") {
    parts.push(a.adjustmentReason === "counted" ? "new count" : a.adjustmentReason ?? "reason needed");
  } else if (a.amount !== null) {
    parts.push(a.unitPrice !== null && a.quantity !== null
      ? `${formatMoney(a.amount)} (${a.quantity} × ${formatMoney(a.unitPrice)})`
      : formatMoney(a.amount));
  } else if (a.type === "stock_purchase" && a.costSkipped) {
    parts.push("cost not given");
  } else if (a.type === "stock_purchase") {
    parts.push("cost needed");
  } else {
    parts.push("amount needed");
  }
  if (a.customerName && a.productName) parts.push(safe(a.customerName));
  return parts.join(" · ");
}

export function fmtQuestions(review: EntryReview): string {
  const lines = ["📝 *Almost there — I need a few details before saving:*", ""];
  if (review.actions.length) {
    review.actions.forEach((a, i) => lines.push(actionLine(a, i)));
    lines.push("");
  }
  review.questions.forEach((q) => {
    const tag = q.action !== null && review.actions.length > 1 ? `(${q.action + 1}) ` : "";
    lines.push(`• ${tag}${safe(q.text)}`);
  });
  lines.push("", "_Reply with the details. Nothing has been saved yet. Send *cancel* to drop this entry._");
  return lines.join("\n");
}

export function fmtReview(review: EntryReview, notes: string[] = []): string {
  const n = review.actions.length;
  const lines = [`🧾 *Check ${n === 1 ? "this entry" : `these ${n} entries`}:*`, ""];
  review.actions.forEach((a, i) => lines.push(actionLine(a, i)));
  if (review.ignored.length) lines.push("", `_Not recorded: ${review.ignored.map(safe).join(", ")}_`);
  for (const note of notes) lines.push("", `ℹ️ ${safe(note)}`);
  lines.push("", "Reply *YES* to save, *NO* to cancel, or send a correction.");
  return lines.join("\n");
}

export function fmtSaved(params: {
  transactions: Transaction[];
  inventory: InventoryItem[];
  untrackedProducts: string[];
  todayIn: number;
  todayOut: number;
  replayed: boolean;
}): string {
  const { transactions, inventory, untrackedProducts, todayIn, todayOut, replayed } = params;
  const n = transactions.length;
  const lines = [replayed ? `✅ *Already saved* — ${n === 1 ? "this entry was" : `these ${n} entries were`} saved earlier.` : `✅ *Saved ${n === 1 ? "1 entry" : `${n} entries`}.*`, ""];
  for (const t of transactions) {
    const what = safe(t.productName ?? t.customerName ?? t.rawText);
    const q = quantityText(t.quantity, t.unit ?? null);
    const money = t.type === "stock_adjustment" ? (t.adjustmentReason ?? "adjusted")
      : t.type === "stock_purchase" && t.amount === 0 ? "cost not given" : formatMoney(t.amount);
    lines.push(`• ${VERB[t.type]} — ${what}${q ? ` · ${q}` : ""} · ${money}`);
  }
  const low = inventory.filter((i) => i.quantity !== null && i.quantity <= i.lowStockThreshold);
  if (low.length) lines.push("", `⚠️ Low stock: ${low.map((i) => `${safe(i.productName ?? "item")} (${i.quantity} left)`).join(", ")}`);
  if (untrackedProducts.length) lines.push("", `_Stock isn't tracked for ${untrackedProducts.map(safe).join(", ")}. Record stock received to track it._`);
  if (transactions.some((t) => t.cogsIncomplete)) lines.push("", "_Some goods sold had no recorded cost, so profit for them is incomplete._");
  lines.push("", `Today so far: in ${formatMoney(todayIn)} · out ${formatMoney(todayOut)}`, "_Made a mistake? Send *undo*._");
  return lines.join("\n");
}

export function describeEntry(transactions: Transaction[]): string {
  return transactions.map((t) => {
    const what = safe(t.productName ?? t.customerName ?? t.rawText);
    const money = t.type === "stock_purchase" && t.amount === 0 ? `${t.quantity ?? ""} stock` : formatMoney(t.amount);
    return `${VERB[t.type]} — ${what} · ${money}`;
  }).join("; ").slice(0, 300);
}
