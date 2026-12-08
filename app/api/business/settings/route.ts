/**
 * PUT /api/business/settings — owner updates tax registration and the
 * details printed on receipts. Tax settings apply to entries saved after
 * the change; past entries keep the tax recorded when they were saved.
 */

import { z } from "zod";
import { getAdminDb } from "@/lib/firebase/admin";
import { collections } from "@/lib/firebase/collections";
import { noStore, requireOwner } from "@/lib/server/owner";

const body = z.object({
  businessId: z.string().min(1).max(120),
  tax: z.object({
    registered: z.boolean(),
    ratePercent: z.number().finite().min(0).max(50),
    label: z.string().trim().min(1).max(80),
  }).strict().optional(),
  phone: z.string().trim().max(30).optional(),
  taxId: z.string().trim().max(40).optional(),
}).strict();

export async function PUT(req: Request) {
  let input: z.infer<typeof body>;
  try { input = body.parse(await req.json()); } catch { return noStore({ error: "Check the values and try again." }, 400); }
  const owner = await requireOwner(req, input.businessId);
  if (owner instanceof Response) return owner;
  const now = new Date().toISOString();
  const patch: Record<string, unknown> = { updatedAt: now };
  if (input.tax) patch.tax = { ...input.tax, updatedAt: now };
  if (input.phone !== undefined) patch.phone = input.phone;
  if (input.taxId !== undefined) patch.taxId = input.taxId;
  await getAdminDb().collection(collections.businesses).doc(input.businessId).set(patch, { merge: true });
  return noStore({ business: { ...owner.business, ...patch } });
}
