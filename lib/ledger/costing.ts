import type { InventoryItem } from "@/types/domain";

/** Average cost per unit over units whose cost is known, or null. Safe in the browser. */
export function averageCost(item: Pick<InventoryItem, "costedQuantity" | "costedValue">): number | null {
  const q = item.costedQuantity ?? 0;
  return q > 0 ? (item.costedValue ?? 0) / q : null;
}
