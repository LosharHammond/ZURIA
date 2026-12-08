"use client";

import { InventoryList } from "@/components/inventory/inventory-list";
import { PageSkeleton } from "@/components/ui/skeleton";
import { useBusinessData } from "@/hooks/use-business-data";
import { formatMoney } from "@/lib/utils";

export default function InventoryPage() {
  const { inventory, loading } = useBusinessData();
  if (loading) return <PageSkeleton rows={4} />;
  const value = inventory.reduce((s, i) => s + (i.costedValue ?? 0), 0);
  const low = inventory.filter((i) => (i.quantity ?? 0) > 0 && (i.quantity ?? 0) <= i.lowStockThreshold).length;
  return (
    <div className="space-y-6">
      <header>
        <h1 className="font-display text-3xl font-bold">Stock</h1>
        <p className="mt-1 text-sm text-muted-foreground">Counts change only through entries you check and save — goods in, sales, and stock that is damaged, used or counted.</p>
      </header>
      <dl className="grid grid-cols-2 gap-4 rounded-xl border bg-card p-4">
        <div><dt className="text-xs text-muted-foreground">Stock value at cost</dt><dd className="mt-0.5 font-display text-2xl font-bold tabular">{formatMoney(value)}</dd></div>
        <div><dt className="text-xs text-muted-foreground">Running low</dt><dd className="mt-0.5 font-display text-2xl font-bold tabular">{low}</dd></div>
      </dl>
      <p className="text-sm text-muted-foreground">To adjust stock, record it: &ldquo;2 crates eggs broke&rdquo;, &ldquo;used 1 bag rice in the shop&rdquo;, or &ldquo;I counted 18 bags rice&rdquo;.</p>
      <InventoryList inventory={inventory} />
    </div>
  );
}
