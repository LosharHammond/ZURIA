/**
 * PATCH /api/inventory/item — owner edits display settings of a stock item:
 * usual selling price and reorder level. Quantities and costs change only
 * through reviewed entries (the ledger), never here.
 */

import { z } from "zod";
import { getAdminDb } from "@/lib/firebase/admin";
import { collections } from "@/lib/firebase/collections";
import { noStore, requireOwner } from "@/lib/server/owner";
import type { InventoryItem } from "@/types/domain";

const body = z.object({
  businessId: z.string().min(1).max(120),
  itemId: z.string().min(1).max(200).regex(/^[^/]+$/),
  sellingPrice: z.number().finite().min(0).max(1_000_000).nullable().optional(),
  lowStockThreshold: z.number().finite().min(0).max(1_000_000).optional(),
}).strict();

export async function PATCH(req: Request) {
  let input: z.infer<typeof body>;
  try { input = body.parse(await req.json()); } catch { return noStore({ error: "Check the values and try again." }, 400); }
  const owner = await requireOwner(req, input.businessId);
  if (owner instanceof Response) return owner;

  const db = getAdminDb();
  const ref = db.collection(collections.inventory).doc(input.itemId);
  const updated = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const item = snap.data() as InventoryItem | undefined;
    if (!snap.exists || item?.businessId !== input.businessId) return null;
    const patch: Partial<InventoryItem> = { updatedAt: new Date().toISOString() };
    if (input.sellingPrice !== undefined) patch.sellingPrice = input.sellingPrice === null ? null : Math.round(input.sellingPrice * 100) / 100;
    if (input.lowStockThreshold !== undefined) patch.lowStockThreshold = input.lowStockThreshold;
    tx.update(ref, patch);
    return { ...item, ...patch, id: snap.id };
  });
  if (!updated) return noStore({ error: "That stock item wasn't found." }, 404);
  return noStore({ item: updated });
}
