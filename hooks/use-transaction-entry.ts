"use client";

/**
 * Website record flow: write → review → answer questions → save → undo.
 * The draft text stays in place through errors and outages; nothing is
 * saved until the owner presses Save on a complete review.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@/providers/auth-provider";
import { useAppStore } from "@/stores/app-store";
import { draftText, MAX_ENTRY_TEXT, MAX_ENTRY_DRAFT, type EntryPlan, type EntryReview } from "@/lib/transactions/entry-plan";
import type { EntrySaveResult, EntryUndoResult } from "@/lib/transactions/save-entry";
import { getQueuedTransactions, removeQueuedTransaction } from "@/lib/offline/db";
import type { Transaction } from "@/types/domain";

export type EntryPhase = "writing" | "reviewing" | "answering" | "ready" | "saving" | "saved";

export interface SavedEntry {
  transactions: Transaction[];
  untrackedProducts: string[];
  replayed: boolean;
}

const merge = <T extends { id: string }>(old: T[], next: T[]) => [...next, ...old.filter((item) => !next.some((n) => n.id === item.id))];

export function useTransactionEntry() {
  const { firebaseUser } = useAuth();
  const business = useAppStore((s) => s.business);
  const [text, setTextValue] = useState("");
  const [answers, setAnswers] = useState<Record<number, string>>({});
  const [answerLines, setAnswerLines] = useState<string[]>([]);
  const [plan, setPlan] = useState<EntryPlan | null>(null);
  const [review, setReview] = useState<EntryReview | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [busy, setBusy] = useState<null | "review" | "save" | "undo">(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [saved, setSaved] = useState<SavedEntry | null>(null);
  const [queued, setQueued] = useState<Transaction[]>([]);
  const busyRef = useRef(false);
  const requestId = useRef<string | null>(null);
  const undoRequestId = useRef<string | null>(null);
  const queuedSource = useRef<string | null>(null);

  // Entries typed while offline in older versions of the app were kept on
  // this device without review. They are offered for review, never saved
  // automatically.
  useEffect(() => {
    getQueuedTransactions().then(setQueued).catch(() => setQueued([]));
  }, []);

  const resetReview = () => {
    setPlan(null); setReview(null); setNotes([]); setAnswers({}); setAnswerLines([]);
    requestId.current = null;
  };

  const setText = useCallback((value: string) => {
    if (busyRef.current) return;
    setTextValue(value);
    setPlan(null); setReview(null); setNotes([]); setAnswers({}); setAnswerLines([]);
    setError(null); setInfo(null); setSaved(null);
    requestId.current = null;
  }, []);

  const setAnswer = useCallback((index: number, value: string) => {
    setAnswers((a) => ({ ...a, [index]: value }));
  }, []);

  async function call<T>(body: Record<string, unknown>): Promise<T> {
    if (!navigator.onLine) throw new Error("You're offline. Your entry is still here — connect to review and save it. Nothing was saved.");
    if (!firebaseUser || !business?.id) throw new Error("Please sign in again.");
    const token = await firebaseUser.getIdToken();
    const response = await fetch("/api/transactions/entry", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ ...body, businessId: business.id }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error ?? "Something went wrong. Nothing was saved.");
    return data as T;
  }

  const currentDraft = (extra: string[] = answerLines) => draftText(text, extra);

  /** Review the message (and any answers given so far). */
  async function runReview() {
    if (busyRef.current || !text.trim()) return;
    if (text.length > MAX_ENTRY_TEXT) {
      setError(`Please shorten this entry to ${MAX_ENTRY_TEXT} characters. Your text is kept and nothing was saved.`);
      return;
    }
    const newAnswers = review ? review.questions.map((_, i) => answers[i]?.trim() ?? "").filter(Boolean) : [];
    if (review && review.questions.length && !newAnswers.length) {
      setError("Type an answer to at least one question, then update the review.");
      return;
    }
    const lines = [...answerLines, ...newAnswers];
    if (currentDraft(lines).length > MAX_ENTRY_DRAFT) {
      setError("This entry and its answers are too long. Edit it into smaller entries. Your text is kept and nothing was saved.");
      return;
    }
    busyRef.current = true; setBusy("review"); setError(null); setInfo(null); setSaved(null);
    try {
      const data = await call<{ plan: EntryPlan; review: EntryReview | null; notes?: string[]; message?: string }>({
        mode: "review", text: currentDraft(lines), questions: review?.questions.map((q) => q.text),
      });
      if (!data.review) { setInfo(data.message ?? null); return; }
      setAnswerLines(lines); setAnswers({});
      setPlan(data.plan); setReview(data.review); setNotes(data.notes ?? []);
      requestId.current = null;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't review this entry. Nothing was saved.");
    } finally {
      busyRef.current = false; setBusy(null);
    }
  }

  async function save() {
    if (busyRef.current || !plan || !review?.ready) return;
    busyRef.current = true; setBusy("save"); setError(null);
    // The same ID is reused on retry, so a lost response can never save twice.
    requestId.current ??= crypto.randomUUID();
    try {
      const result = await call<EntrySaveResult>({ mode: "save", text: currentDraft(), plan, requestId: requestId.current });
      const store = useAppStore.getState();
      store.setTransactions(merge(store.transactions, result.transactions));
      store.setInventory(merge(store.inventory, result.inventory));
      store.setDebts(merge(store.debts, result.debts));
      store.setLoans(merge(store.loans, result.loans));
      store.setSuppliers(merge(store.suppliers, result.suppliers ?? []));
      if (queuedSource.current) {
        await removeQueuedTransaction(queuedSource.current).catch(() => {});
        setQueued((q) => q.filter((t) => t.id !== queuedSource.current));
        queuedSource.current = null;
      }
      setSaved({ transactions: result.transactions, untrackedProducts: result.untrackedProducts ?? [], replayed: result.replayed });
      setTextValue(""); resetReview();
      undoRequestId.current = null;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't confirm the save. Press save again to check safely.");
    } finally {
      busyRef.current = false; setBusy(null);
    }
  }

  async function undoSaved() {
    if (busyRef.current || !saved) return;
    busyRef.current = true; setBusy("undo"); setError(null);
    undoRequestId.current ??= crypto.randomUUID();
    try {
      const result = await call<EntryUndoResult>({ mode: "undo", requestId: undoRequestId.current, transactionIds: saved.transactions.map((t) => t.id) });
      applyUndo(result);
      setSaved(null);
      setInfo("Undone. Stock and balances were restored.");
      undoRequestId.current = null;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't undo. Please try again.");
    } finally {
      busyRef.current = false; setBusy(null);
    }
  }

  function editMessage() {
    resetReview(); setError(null);
  }

  function reviewQueued(item: Transaction) {
    setText(item.rawText);
    queuedSource.current = item.id;
  }

  async function discardQueued(id: string) {
    await removeQueuedTransaction(id).catch(() => {});
    setQueued((q) => q.filter((t) => t.id !== id));
  }

  const phase: EntryPhase = busy === "save" ? "saving" : busy === "review" ? "reviewing"
    : saved ? "saved" : review ? (review.ready ? "ready" : "answering") : "writing";

  return {
    text, setText, answers, setAnswer, answerLines, review, notes, phase, busy, error, info, saved, queued,
    runReview, save, undoSaved, editMessage, reviewQueued, discardQueued,
  };
}

/** Apply an undo result to the local store. */
export function applyUndo(result: EntryUndoResult) {
  const store = useAppStore.getState();
  const removed = new Set(result.transactions.map((t) => t.id));
  store.setTransactions(store.transactions.filter((t) => !removed.has(t.id)));
  store.setInventory(merge(store.inventory, result.inventory));
  store.setDebts(merge(store.debts, result.debts));
  store.setLoans(merge(store.loans, result.loans));
  store.setSuppliers(merge(store.suppliers, result.suppliers ?? []));
}

/** Undo one saved transaction from the records list. */
export function useUndoTransaction() {
  const { firebaseUser } = useAuth();
  const business = useAppStore((s) => s.business);
  const requestIds = useRef(new Map<string, string>());
  return useCallback(async (transactionId: string) => {
    if (!navigator.onLine) throw new Error("You're offline. Connect to undo this entry.");
    if (!firebaseUser || !business?.id) throw new Error("Please sign in again.");
    const requestId = requestIds.current.get(transactionId) ?? crypto.randomUUID();
    requestIds.current.set(transactionId, requestId);
    const token = await firebaseUser.getIdToken();
    const response = await fetch("/api/transactions/entry", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ mode: "undo", businessId: business.id, requestId, transactionIds: [transactionId] }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error ?? "Couldn't undo this entry.");
    applyUndo(data as EntryUndoResult);
    requestIds.current.delete(transactionId);
  }, [firebaseUser, business?.id]);
}
