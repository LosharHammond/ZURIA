"use client";

import { memo, useState } from "react";
import { BookOpen, Loader2, RotateCcw } from "lucide-react";
import { format } from "date-fns";
import type { Transaction } from "@/types/domain";
import { useUndoTransaction } from "@/hooks/use-transaction-entry";
import { KIND_LABEL, Money, QuantityChip } from "./entry-parts";

function Row({ transaction: t }: { transaction: Transaction }) {
  const undo = useUndoTransaction();
  const [confirming, setConfirming] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stockOnly = t.type === "stock_purchase" && t.amount === 0;
  const when = (() => { try { return format(new Date(t.createdAt), "d MMM, HH:mm"); } catch { return ""; } })();

  async function confirmUndo() {
    setWorking(true); setError(null);
    try { await undo(t.id); }
    catch (err) { setError(err instanceof Error ? err.message : "Couldn't undo this entry."); setWorking(false); setConfirming(false); }
  }

  return (
    <li className="py-3">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="break-words font-medium">{t.productName ?? t.customerName ?? (t.notes || t.rawText)}</p>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <span>{stockOnly ? "Stock in" : KIND_LABEL[t.type] ?? t.type}</span>
            {t.customerName && t.productName && <span>{t.customerName}</span>}
            {when && <time dateTime={t.createdAt}>{when}</time>}
          </p>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          {stockOnly ? <span className="text-xs text-muted-foreground">no money</span> : <Money amount={t.amount} type={t.type} />}
          {t.quantity !== null && t.quantity > 0 && <QuantityChip quantity={t.quantity} unit={t.unit ?? undefined} />}
        </div>
        <button type="button" onClick={() => setConfirming(true)} aria-label={`Undo ${KIND_LABEL[t.type]} ${t.productName ?? t.customerName ?? ""}`}
          className="-mr-2 flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground">
          <RotateCcw className="h-4 w-4" aria-hidden />
        </button>
      </div>
      {confirming && (
        <div className="mt-2 rounded-lg bg-muted p-3 text-sm" role="group" aria-label="Confirm undo">
          <p>Undo this entry? Stock, debts and loans it changed are restored. It stays in your history as undone.</p>
          <div className="mt-2 flex gap-2">
            <button type="button" onClick={confirmUndo} disabled={working}
              className="flex h-11 flex-1 items-center justify-center gap-2 rounded-lg bg-destructive px-3 font-semibold text-destructive-foreground disabled:opacity-60">
              {working && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />} Undo entry
            </button>
            <button type="button" onClick={() => setConfirming(false)} disabled={working}
              className="h-11 flex-1 rounded-lg border bg-card px-3 font-semibold">Keep it</button>
          </div>
        </div>
      )}
      {error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
    </li>
  );
}

export const RecentActivity = memo(function RecentActivity({ transactions, limit = 20 }: { transactions: Transaction[]; limit?: number }) {
  const active = transactions.filter((t) => !t.deleted);
  if (!active.length) {
    return (
      <div className="rounded-xl border border-dashed p-6 text-center">
        <BookOpen className="mx-auto h-6 w-6 text-muted-foreground" aria-hidden />
        <p className="mt-2 font-medium">No records yet</p>
        <p className="mt-1 text-sm text-muted-foreground">Your first sale, stock delivery or expense will appear here.</p>
      </div>
    );
  }
  return (
    <ul className="divide-y rounded-xl border bg-card px-4">
      {active.slice(0, limit).map((t) => <Row key={t.id} transaction={t} />)}
    </ul>
  );
});
