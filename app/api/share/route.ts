/**
 * POST /api/share — create a link to a receipt (for a saved sale or credit
 * sale) or to a customer/supplier statement. Counts as one retrieval.
 */

import { z } from "zod";
import { getAdminDb } from "@/lib/firebase/admin";
import { collections } from "@/lib/firebase/collections";
import { consumeRetrieval, retrievalLimitMessage } from "@/lib/billing/retrievals";
import { createShareToken } from "@/lib/server/share-token";
import { noStore, requireOwner } from "@/lib/server/owner";
import { APP_URL } from "@/lib/config";

const body = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("receipt"), businessId: z.string().min(1).max(120), transactionId: z.string().min(1).max(200).regex(/^[^/]+$/) }),
  z.object({ kind: z.literal("statement"), businessId: z.string().min(1).max(120), name: z.string().trim().min(1).max(120), party: z.enum(["customer", "supplier"]) }),
]);

export async function POST(req: Request) {
  let input: z.infer<typeof body>;
  try { input = body.parse(await req.json()); } catch { return noStore({ error: "That request isn't valid." }, 400); }
  const owner = await requireOwner(req, input.businessId);
  if (owner instanceof Response) return owner;

  if (input.kind === "receipt") {
    const t = await getAdminDb().collection(collections.transactions).doc(input.transactionId).get();
    const data = t.data();
    if (!t.exists || data?.businessId !== input.businessId || data?.deleted) return noStore({ error: "That entry wasn't found." }, 404);
    if (!["sale", "debt", "repayment"].includes(String(data?.type))) return noStore({ error: "Receipts are for sales and payments." }, 400);
  }
  const usage = await consumeRetrieval(owner.uid, owner.plan);
  if (!usage.allowed) return noStore({ error: retrievalLimitMessage(usage), code: "retrieval_limit" }, 402);

  const token = input.kind === "receipt"
    ? createShareToken({ k: "receipt", b: input.businessId, t: input.transactionId })
    : createShareToken({ k: "statement", b: input.businessId, n: input.name, p: input.party });
  const origin = new URL(req.url).origin;
  const base = process.env.NODE_ENV === "production" ? APP_URL : origin;
  return noStore({ url: `${base}/share/${token}`, usage });
}
