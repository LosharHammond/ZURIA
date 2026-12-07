"use client";

import { useEffect } from "react";
import { Send, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { GlassCard } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { useTransactionEntry } from "@/hooks/use-transaction-entry";
import { useAppStore } from "@/stores/app-store";
import { formatMoney } from "@/lib/utils";
import { TRANSACTION_TYPE_LABELS } from "@/types/domain";
import type { BusinessCategory } from "@/types/domain";

// ─── Business-aware example hints ─────────────────────────────────────────────

function getHints(category?: BusinessCategory): string[] {
  switch (category) {
    case "barber":
    case "salon":
      return ["Cut hair 15", "Shave 20", "Braiding 80", "Ama owes me 50", "Bought clippers 200", "Paid rent 300", "Salary Adjoa 400", "Kojo paid 50"];
    case "food":
    case "restaurant":
      return ["Sold rice 10", "5 plates fufu 50", "Ama owes me 30", "Kojo paid 30", "Bought tomatoes 80", "Paid gas 50", "Salary Adjoa 400", "Bought cooking oil 200"];
    case "momo":
      return ["Sent 200 momo", "Received 100", "Float charges 5", "Ama owes me 50", "Bought float 500", "Paid ECG 50"];
    case "pharmacy":
      return ["Sold paracetamol 5", "Sold malaria drugs 20", "Ama owes me 100", "Bought stock 500", "Kojo paid 100", "Paid rent 400"];
    case "spare-parts":
    case "hardware":
      return ["Sold oil filter 80", "Sold cement 30", "Ama owes me 200", "Bought stock 1000", "Kojo paid 200", "Paid rent 500"];
    default:
      return ["Sold rice 120", "Ama owes me 200", "Kojo paid 70", "Bought stock 800", "Paid ECG 50", "Salary Kofi 500", "Tax 200", "Borrowed 1000 from Barclays"];
  }
}

function getPlaceholder(category?: BusinessCategory): string {
  switch (category) {
    case "barber": case "salon":   return '"Cut hair 15" or "Ama owes me 50" or "Paid rent 300"…';
    case "food": case "restaurant": return '"Sold rice 10" or "Ama owes me 30" or "Paid gas 50"…';
    case "momo":                    return '"Sent 200 momo" or "Received 100" or "Float 500"…';
    default:                        return '"Sold rice 120" or "Ama owes me 200" or "Paid ECG 50"…';
  }
}

// ─── Component ────────────────────────────────────────────────────────────────

interface Props {
  initialText?: string;
  onInitialUsed?: () => void;
}

export function TransactionComposer({ initialText, onInitialUsed }: Props) {
  const { text, setText, plan, saving, error, success, submit } = useTransactionEntry();
  const category = useAppStore((s) => s.business?.category);
  const hints = getHints(category);

  // Sync external prefill (from quick action buttons on dashboard).
  // `setText` is stable (Zustand setter). `onInitialUsed` is wrapped in
  // useCallback by the parent but we include it to satisfy the rules of hooks.
  useEffect(() => {
    if (initialText) {
      setText(initialText);
      onInitialUsed?.();
    }
  }, [initialText, setText, onInitialUsed]);

  return (
    <GlassCard>
      <div className="mb-3 flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-primary/15">
          <Sparkles className="h-5 w-5 text-primary" />
        </div>
        <div>
          <p className="font-bold leading-tight">What happened today?</p>
          <p className="text-xs text-muted-foreground">Describe your stock changes, sales or expenses. Review before saving.</p>
        </div>
      </div>

      {/* Quick hint chips — always visible, tap to fill */}
      <div className="mb-3 flex flex-wrap gap-1.5">
        {hints.map((hint) => (
          <button
            key={hint}
            type="button"
            onClick={() => setText(hint)}
            disabled={saving}
            className="rounded-full bg-white/[0.06] px-3 py-1 text-xs text-muted-foreground hover:bg-white/[0.12] hover:text-foreground transition-colors active:scale-95"
          >
            {hint}
          </button>
        ))}
      </div>

      <Textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={getPlaceholder(category)}
        rows={3}
        maxLength={500}
        disabled={saving}
        aria-label="Business entry"
        className="text-base"
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && text.trim() && !plan?.questions.length) {
            e.preventDefault();
            submit();
          }
        }}
      />

      {plan && (
        <div className="mt-3 space-y-3 rounded-2xl bg-white/[0.06] p-4" aria-live="polite">
          <p className="text-sm font-semibold">Review {plan.actions.length} {plan.actions.length === 1 ? "entry" : "entries"}</p>
          {plan.actions.map((action, index) => (
            <div key={index} className="border-t border-white/10 pt-2 text-sm">
              <p className="font-medium">{action.type === "stock_purchase" && action.amount === null ? "Stock received" : TRANSACTION_TYPE_LABELS[action.type]}</p>
              <p className="break-words text-muted-foreground">{action.productName ?? action.customerName ?? action.sourceText}</p>
              {action.quantity !== null && <p>{action.quantity} {action.unit ?? "(unit needed)"}</p>}
              <p className={action.amount !== null ? "font-semibold" : "text-muted-foreground"}>
                {action.amount !== null ? formatMoney(action.amount) : action.type === "stock_purchase" ? "Stock only · no money recorded" : "Sale value / money amount needed"}
              </p>
            </div>
          ))}
          {plan.questions.length > 0 && (
            <div className="rounded-xl bg-amber-400/10 p-3 text-sm text-amber-200">
              <p className="font-semibold">A few details are needed</p>
              <ul className="mt-2 list-disc space-y-1 pl-4">{plan.questions.map((question, index) => <li key={index}>{question}</li>)}</ul>
              <p className="mt-2">Add these details to your message above, then review again. Nothing has been saved.</p>
            </div>
          )}
        </div>
      )}

      {success && <p role="status" className="mt-3 text-sm text-emerald-400">{success}</p>}

      {error && (
        <p className="mt-2 text-xs text-rose-400">⚠ {error}</p>
      )}

      <Button
        className="mt-3 w-full"
        onClick={submit}
        disabled={!text.trim() || saving || !!plan?.questions.length}
      >
        {saving ? (plan ? "Saving…" : "Reviewing…") : plan ? `Save ${plan.actions.length} ${plan.actions.length === 1 ? "entry" : "entries"}` : "Review entry"} <Send className="ml-2 h-4 w-4" />
      </Button>
    </GlassCard>
  );
}
