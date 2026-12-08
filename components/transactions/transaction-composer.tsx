"use client";

import { useEffect, useId, useRef } from "react";
import { AlertCircle, CheckCircle2, Loader2, RotateCcw, Send, Smartphone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useTransactionEntry } from "@/hooks/use-transaction-entry";
import { MAX_ENTRY_TEXT } from "@/lib/transactions/entry-plan";
import { KIND_LABEL, Money, QuantityChip } from "./entry-parts";

const EXAMPLES = ["Sold rice 120", "Ama paid 50", "Received 20 bags gari"];
interface Props { initialText?: string; onInitialUsed?: () => void; headingLevel?: "h1" | "h2" }

export function TransactionComposer({ initialText, onInitialUsed, headingLevel = "h2" }: Props) {
  const entry = useTransactionEntry();
  const { text, setText, review, busy, error, info, saved, queued } = entry;
  const id = useId();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const answerRef = useRef<HTMLInputElement>(null);
  const question = review?.questions[0];
  const Heading = headingLevel;
  useEffect(() => { if (initialText) { setText(initialText); onInitialUsed?.(); } }, [initialText, onInitialUsed, setText]);
  useEffect(() => { if (question) answerRef.current?.focus(); }, [question]);
  useEffect(() => { if (saved) inputRef.current?.focus({ preventScroll: true }); }, [saved]);

  return (
    <section aria-labelledby={`${id}-heading`} className="rounded-xl border bg-card p-4 shadow-panel sm:p-5">
      <Heading id={`${id}-heading`} className="font-display text-2xl font-bold leading-tight sm:text-[1.75rem]">What happened?</Heading>
      <p id={`${id}-help`} className="mt-1 text-sm text-muted-foreground">Type it your way. I&apos;ll record it. You can undo anytime.</p>
      {queued.length > 0 && !review && (
        <div className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
          <p className="flex items-center gap-2 font-semibold"><Smartphone className="h-4 w-4" aria-hidden /> Kept on this phone while offline</p>
          {queued.slice(0, 5).map((q) => <div key={q.id} className="mt-2 flex flex-wrap items-center gap-2">
            <span className="min-w-0 flex-1 break-words">{q.rawText}</span>
            <Button variant="outline" size="sm" className="min-h-11" onClick={() => entry.reviewQueued(q)}>Use this</Button>
            <Button variant="ghost" size="sm" className="min-h-11" onClick={() => entry.discardQueued(q.id)}>Discard</Button>
          </div>)}
        </div>
      )}
      {!question ? (
        <div className="mt-4">
          <label htmlFor={`${id}-text`} className="sr-only">What happened in your business?</label>
          <Textarea ref={inputRef} id={`${id}-text`} aria-describedby={`${id}-help`} value={text}
            onChange={(event) => setText(event.target.value)} placeholder="e.g. sold 3 soap, Ama paid me 50"
            rows={3} readOnly={!!busy} aria-invalid={text.length > MAX_ENTRY_TEXT} className="text-base"
            onKeyDown={(event) => { if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void entry.runReview(); } }} />
          {text.length > MAX_ENTRY_TEXT && <p role="alert" className="mt-1 text-sm text-destructive">Please split this into shorter messages. Your words are kept.</p>}
          {!text && !saved && <div className="mt-2 flex flex-wrap gap-2" aria-label="Examples">{EXAMPLES.map((example) => (
            <button key={example} type="button" onClick={() => setText(example)} className="min-h-11 rounded-lg border border-dashed border-foreground/20 px-3 text-left text-sm text-muted-foreground hover:border-primary hover:text-foreground">{example}</button>
          ))}</div>}
          <Button className="mt-3 h-12 w-full text-base" onClick={() => entry.runReview()} disabled={!text.trim() || text.length > MAX_ENTRY_TEXT || !!busy}>
            {busy === "review" ? <><Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Recording…</> : <><Send className="h-4 w-4" aria-hidden /> Send</>}
          </Button>
        </div>
      ) : (
        <div className="mt-4 rounded-lg border bg-accent/40 p-3" aria-live="polite">
          <p className="text-sm font-medium text-muted-foreground">One quick thing</p>
          <label htmlFor={`${id}-answer`} className="mt-1 block text-lg font-semibold">{question.text}</label>
          {question.choices?.length ? <div className="mt-3 flex flex-wrap gap-2">{question.choices.map((choice) => (
            <Button key={choice} variant="outline" className="min-h-12" disabled={!!busy} onClick={() => entry.sendAnswer(choice)}>{choice}</Button>
          ))}</div> : null}
          <Input ref={answerRef} id={`${id}-answer`} className="mt-3 h-12 bg-background text-base" value={entry.answers[0] ?? ""}
            onChange={(event) => entry.setAnswer(0, event.target.value)} placeholder="Your answer" maxLength={200} disabled={!!busy}
            inputMode={question.field === "amount" || question.field === "quantity" ? "decimal" : "text"}
            onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void entry.runReview(); } }} />
          <Button className="mt-2 h-12 w-full" disabled={!!busy || !entry.answers[0]?.trim()} onClick={() => entry.runReview()}>
            {busy ? <><Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Recording…</> : "Send answer"}
          </Button>
          <button type="button" className="mt-1 min-h-11 text-sm text-muted-foreground underline underline-offset-4" disabled={!!busy} onClick={entry.editMessage}>Edit my message</button>
        </div>
      )}
      {saved && <div role="status" className="mt-4 rounded-lg border border-primary/25 bg-accent p-3">
        <div className="flex items-center justify-between gap-3">
          <p className="flex items-center gap-2 font-semibold text-accent-foreground"><CheckCircle2 className="h-5 w-5 shrink-0" aria-hidden />
            {saved.replayed ? "Already recorded" : "Saved"}{saved.transactions.length > 1 ? ` · ${saved.transactions.length} entries` : ""}
          </p>
          <Button variant="outline" size="sm" className="min-h-11 shrink-0" onClick={entry.undoSaved} disabled={!!busy}>
            {busy === "undo" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <RotateCcw className="h-4 w-4" aria-hidden />} Undo
          </Button>
        </div>
        {saved.transactions.slice(0, 2).map((transaction) => <div key={transaction.id} className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          <span>{KIND_LABEL[transaction.type]} · {transaction.productName ?? transaction.customerName ?? transaction.rawText}</span>
          {transaction.quantity !== null && <QuantityChip quantity={transaction.quantity} unit={transaction.unit ?? undefined} />}
          {transaction.type !== "stock_adjustment" && !(transaction.type === "stock_purchase" && transaction.amount === 0) && <Money amount={transaction.amount} type={transaction.type} />}
        </div>)}
        {saved.transactions.length > 2 && <details className="mt-2 text-sm"><summary className="min-h-11 cursor-pointer pt-2 text-muted-foreground">See all entries</summary>
          <ul className="space-y-2">{saved.transactions.slice(2).map((transaction) => <li key={transaction.id}>{KIND_LABEL[transaction.type]} · {transaction.productName ?? transaction.customerName ?? transaction.rawText}</li>)}</ul>
        </details>}
      </div>}
      {info && <p role="status" className="mt-3 text-sm text-muted-foreground">{info}</p>}
      {error && <p role="alert" className="mt-3 flex gap-2 rounded-lg bg-destructive/10 p-3 text-sm text-destructive">
        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /><span>{error}</span>
      </p>}
    </section>
  );
}
