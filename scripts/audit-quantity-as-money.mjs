#!/usr/bin/env node
/**
 * READ-ONLY audit: list saved transactions whose money amount may really be
 * a quantity (the old "sold 34 soap" → GH₵34 bug, or "received 234 gari" →
 * GH₵234). It never writes, deletes or edits anything. Review the CSV with
 * the business owner; correct entries by undoing them in the app and
 * recording them again. Do not delete rows because their text looks
 * duplicated.
 *
 * Usage (uses the same Admin credentials as the app):
 *   FIREBASE_PROJECT_ID=... FIREBASE_CLIENT_EMAIL=... FIREBASE_PRIVATE_KEY=... \
 *     node scripts/audit-quantity-as-money.mjs [--business=<id>] [--limit=5000] > suspects.csv
 */
import { cert, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, "").split("=")));
const limit = Number(args.limit ?? 5000);
const key = (process.env.FIREBASE_PRIVATE_KEY ?? "").replace(/^["']|["']$/g, "").replace(/\\n/g, "\n");
const app = process.env.FIREBASE_CLIENT_EMAIL && key.includes("BEGIN PRIVATE KEY")
  ? initializeApp({ credential: cert({ projectId: process.env.FIREBASE_PROJECT_ID, clientEmail: process.env.FIREBASE_CLIENT_EMAIL, privateKey: key }) })
  : initializeApp({ projectId: process.env.FIREBASE_PROJECT_ID });
const db = getFirestore(app);

const MONEY_BEFORE = /(?:gh\s*₵|ghs|gh¢|ghc|gh|₵|cedis?|for|at|cost|price|paid|worth|total)\s*$/i;
const MONEY_AFTER = /^\s*(?:cedis?|ghs|gh₵|₵|p\b|pesewas?)/i;

/** True when `amount` appears in the text only as a count before a word. */
function looksLikeQuantity(text, amount) {
  if (!text || !Number.isFinite(amount) || amount <= 0) return false;
  const re = /\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g;
  let seen = 0, countLike = 0;
  for (const m of text.matchAll(re)) {
    if (Math.abs(Number(m[0].replace(/,/g, "")) - amount) > 0.005) continue;
    seen++;
    const before = text.slice(Math.max(0, m.index - 12), m.index);
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 12);
    if (!MONEY_BEFORE.test(before) && !MONEY_AFTER.test(after) && /^\s+[a-z]/i.test(after)) countLike++;
  }
  return seen > 0 && countLike === seen;
}

const csv = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
let query = db.collection("transactions");
if (args.business) query = query.where("businessId", "==", args.business);
const snap = await query.limit(limit).get();

console.log(["transactionId", "businessId", "type", "amount", "quantity", "productName", "rawText", "createdAt", "channel", "reason"].join(","));
let flagged = 0;
for (const doc of snap.docs) {
  const t = doc.data();
  if (t.deleted) continue;
  const text = String(t.rawText ?? t.notes ?? "");
  const reasons = [];
  if (looksLikeQuantity(text, t.amount)) reasons.push("amount written only as a count before an item");
  if (t.quantity && Math.abs(t.quantity - t.amount) < 0.005 && !MONEY_AFTER.test(text.split(String(t.amount))[1] ?? "")) reasons.push("amount equals quantity");
  if (!reasons.length) continue;
  flagged++;
  const created = t.createdAt?.toDate?.()?.toISOString?.() ?? t.createdAt;
  console.log([doc.id, t.businessId, t.type, t.amount, t.quantity, t.productName, text, created, t.channel ?? "legacy", reasons.join("; ")].map(csv).join(","));
}
console.error(`Scanned ${snap.size} transactions, flagged ${flagged} for review. Nothing was changed.`);
