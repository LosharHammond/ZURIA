"use client";

import { Truck } from "lucide-react";
import type { Supplier } from "@/types/domain";
import { formatMoney } from "@/lib/utils";
import { ShareLinkButton } from "@/components/share-link-button";

export function SupplierList({ suppliers }: { suppliers: Supplier[] }) {
  const open = suppliers.filter((s) => s.outstandingAmount > 0).sort((a, b) => b.outstandingAmount - a.outstandingAmount);
  if (!open.length) {
    return (
      <div className="rounded-xl border border-dashed p-6 text-center">
        <Truck className="mx-auto h-6 w-6 text-muted-foreground" aria-hidden />
        <p className="mt-2 font-medium">You don&apos;t owe any suppliers</p>
        <p className="mt-1 text-sm text-muted-foreground">Record goods bought on credit: &ldquo;Took 10 bags rice on credit from Kofi for 3000 cedis&rdquo;. When you pay: &ldquo;Paid Kofi 1000 cedis&rdquo;.</p>
      </div>
    );
  }
  return (
    <ul className="divide-y rounded-xl border bg-card">
      {open.map((s) => (
        <li key={s.id} className="p-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="break-words font-display text-lg font-bold capitalize">{s.supplierName}</p>
              <p className="text-xs text-muted-foreground">{formatMoney(s.originalAmount - s.outstandingAmount)} paid of {formatMoney(s.originalAmount)}</p>
            </div>
            <p className="shrink-0 font-display text-xl font-bold tabular text-money-out">{formatMoney(s.outstandingAmount)}</p>
          </div>
          <div className="mt-3">
            <ShareLinkButton target={{ kind: "statement", name: s.supplierName, party: "supplier" }} label="Statement" message="Here is our account statement." />
          </div>
        </li>
      ))}
    </ul>
  );
}
