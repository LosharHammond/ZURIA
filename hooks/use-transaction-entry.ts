"use client";

import { useCallback, useRef, useState } from "react";
import { useAuth } from "@/providers/auth-provider";
import { useAppStore } from "@/stores/app-store";
import { entryPlanSchema, type EntryPlan } from "@/lib/transactions/entry-plan";
import type { EntrySaveResult } from "@/lib/transactions/save-entry";

export function useTransactionEntry() {
  const { firebaseUser } = useAuth();
  const business = useAppStore((s) => s.business);
  const [text, setTextValue] = useState("");
  const [plan, setPlan] = useState<EntryPlan | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const busy = useRef(false);
  const requestId = useRef<string | null>(null);
  const setText = useCallback((value: string) => {
    if (busy.current) return;
    setTextValue(value); setPlan(null); setError(null); setSuccess(null);
    requestId.current = null;
  }, []);

  async function submit() {
    if (busy.current || !text.trim() || !business?.id || !firebaseUser) return;
    if (plan?.questions.length) return;
    busy.current = true; setSaving(true); setError(null); setSuccess(null);
    try {
      if (!navigator.onLine) throw new Error("Connect to review this entry. Your message is still here; nothing was saved.");
      const token = await firebaseUser.getIdToken();
      // Keep this ID on a failed save. Retrying cannot apply stock or money twice.
      if (plan && !requestId.current) requestId.current = crypto.randomUUID();
      const response = await fetch("/api/transactions/entry", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(plan
          ? { mode: "save", businessId: business.id, text, plan, requestId: requestId.current }
          : { mode: "review", businessId: business.id, text }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Couldn't process this entry. Please try again.");
      if (!plan) {
        setPlan(entryPlanSchema.parse(data.plan));
      } else {
        const result = data as EntrySaveResult;
        const store = useAppStore.getState();
        const merge = <T extends { id: string }>(old: T[], next: T[]) => [...next, ...old.filter((item) => !next.some((n) => n.id === item.id))];
        store.setTransactions(merge(store.transactions, result.transactions));
        store.setInventory(merge(store.inventory, result.inventory));
        store.setDebts(merge(store.debts, result.debts));
        store.setLoans(merge(store.loans, result.loans));
        setSuccess(`${result.transactions.length} ${result.transactions.length === 1 ? "entry" : "entries"} saved.`);
        setTextValue(""); setPlan(null); requestId.current = null;
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't process this entry. Please try again.");
    } finally {
      busy.current = false; setSaving(false);
    }
  }
  return { text, setText, plan, saving, error, success, submit };
}
