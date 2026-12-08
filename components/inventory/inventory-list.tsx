"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { Boxes, Loader2, Pencil } from "lucide-react";
import type { InventoryItem } from "@/types/domain";
import { averageCost } from "@/lib/ledger/costing";
import { formatMoney, cn } from "@/lib/utils";
import { useOwnerApi, ApiError } from "@/hooks/use-owner-api";
import { useAppStore } from "@/stores/app-store";

const unitLabel = (u?: string | null) => (u && u !== "pieces" ? u : "pcs");

export function InventoryList({ inventory }: { inventory: InventoryItem[] }) {
  const items = inventory.filter((i) => (i.quantity ?? 0) > 0 || (i.costedValue ?? 0) > 0 || i.sellingPrice);
  if (!items.length) {
    return (
      <div className="rounded-xl border border-dashed p-6 text-center">
        <Boxes className="mx-auto h-6 w-6 text-muted-foreground" aria-hidden />
        <p className="mt-2 font-medium">No stock recorded yet</p>
        <p className="mt-1 text-sm text-muted-foreground">Record goods coming in, e.g. &ldquo;Received 20 bags of rice for 6000 cedis&rdquo;.</p>
        <Link href="/transactions" className="mt-3 inline-flex h-11 items-center rounded-lg bg-primary px-4 font-semibold text-primary-foreground">Record stock</Link>
      </div>
    );
  }
  const sorted = [...items].sort((a, b) => {
    const low = (i: InventoryItem) => (i.quantity ?? 0) <= i.lowStockThreshold;
    return Number(low(b)) - Number(low(a)) || (a.productName ?? "").localeCompare(b.productName ?? "");
  });
  return <ul className="divide-y rounded-xl border bg-card">{sorted.map((item) => <StockRow key={item.id} item={item} />)}</ul>;
}

function StockRow({ item }: { item: InventoryItem }) {
  const [editing, setEditing] = useState(false);
  const qty = item.quantity ?? 0;
  const avg = averageCost(item);
  const uncosted = Math.max(0, Math.round((qty - (item.costedQuantity ?? 0)) * 1000) / 1000);
  const low = qty <= item.lowStockThreshold;
  const margin = avg !== null && item.sellingPrice ? item.sellingPrice - avg : null;
  return (
    <li className="p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="break-words font-display text-lg font-bold">{item.productName}</p>
          <p className="mt-0.5 text-sm text-muted-foreground">
            {avg !== null ? `Costs ${formatMoney(avg)} per ${unitLabel(item.unit).replace(/s$/, "")} on average` : "Cost not recorded"}
            {item.sellingPrice ? ` · sells for ${formatMoney(item.sellingPrice)}` : ""}
            {margin !== null ? ` · ${formatMoney(margin)} profit each` : ""}
          </p>
          {uncosted > 0 && avg !== null && <p className="mt-0.5 text-xs text-amber-800">{uncosted} {unitLabel(item.unit)} have no recorded cost</p>}
        </div>
        <div className="shrink-0 text-right">
          <p className={cn("font-display text-2xl font-bold tabular", low && "text-money-out")}>{qty}<span className="ml-1 text-sm font-normal text-muted-foreground">{unitLabel(item.unit)}</span></p>
          {(item.costedValue ?? 0) > 0 && <p className="text-xs text-muted-foreground">worth {formatMoney(item.costedValue ?? 0)}</p>}
          {low && <p className="text-xs font-semibold text-money-out">Low — reorder at {item.lowStockThreshold}</p>}
        </div>
      </div>
      {!editing ? (
        <button type="button" onClick={() => setEditing(true)} className="mt-2 inline-flex h-11 items-center gap-2 text-sm font-medium text-primary">
          <Pencil className="h-4 w-4" aria-hidden /> Selling price and reorder level
        </button>
      ) : <EditItem item={item} onDone={() => setEditing(false)} />}
    </li>
  );
}

function EditItem({ item, onDone }: { item: InventoryItem; onDone: () => void }) {
  const api = useOwnerApi();
  const priceId = useId(), levelId = useId();
  const [price, setPrice] = useState(item.sellingPrice?.toString() ?? "");
  const [level, setLevel] = useState(item.lowStockThreshold.toString());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save() {
    const sellingPrice = price.trim() === "" ? null : Number(price);
    const lowStockThreshold = Number(level);
    if ((sellingPrice !== null && (!Number.isFinite(sellingPrice) || sellingPrice < 0)) || !Number.isFinite(lowStockThreshold) || lowStockThreshold < 0) {
      setError("Use numbers only, e.g. 25 or 25.50."); return;
    }
    setBusy(true); setError(null);
    try {
      const res = await api.sendJson<{ item: InventoryItem }>("/api/inventory/item", "PATCH", { itemId: item.id, sellingPrice, lowStockThreshold });
      const store = useAppStore.getState();
      store.setInventory(store.inventory.map((i) => (i.id === item.id ? { ...i, ...res.item } : i)));
      onDone();
    } catch (e) { setError(e instanceof ApiError ? e.message : "Couldn't save."); }
    finally { setBusy(false); }
  }
  return (
    <div className="mt-3 grid gap-3 rounded-lg bg-muted p-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
      <div>
        <label htmlFor={priceId} className="text-sm font-medium">Usual selling price (GH₵ per {unitLabel(item.unit).replace(/s$/, "")})</label>
        <input id={priceId} inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} placeholder="Not set"
          className="mt-1 h-11 w-full rounded-lg border border-input bg-card px-3 text-base" />
      </div>
      <div>
        <label htmlFor={levelId} className="text-sm font-medium">Warn me when stock is at or below</label>
        <input id={levelId} inputMode="decimal" value={level} onChange={(e) => setLevel(e.target.value)}
          className="mt-1 h-11 w-full rounded-lg border border-input bg-card px-3 text-base" />
      </div>
      <div className="flex gap-2">
        <button type="button" onClick={save} disabled={busy} className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-lg bg-primary px-4 font-semibold text-primary-foreground disabled:opacity-60">
          {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />} Save
        </button>
        <button type="button" onClick={onDone} disabled={busy} className="h-11 rounded-lg border bg-card px-4 font-semibold">Cancel</button>
      </div>
      {error && <p role="alert" className="text-sm text-destructive sm:col-span-3">{error}</p>}
      <p className="text-xs text-muted-foreground sm:col-span-3">The selling price is a reference for you. ZURIA never fills it into entries — you always say the price.</p>
    </div>
  );
}
