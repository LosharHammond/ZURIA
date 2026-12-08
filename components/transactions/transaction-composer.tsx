"use client";

import { useEffect, useId, useRef } from "react";
import { AlertCircle, CheckCircle2, Loader2, PencilLine, RotateCcw, Smartphone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useTransactionEntry } from "@/hooks/use-transaction-entry";
import { formatMoney, cn } from "@/lib/utils";
import type { EntryReview, ReviewedAction, ReviewQuestion } from "@/lib/transactions/entry-plan";
import { MAX_ENTRY_TEXT } from "@/lib/transactions/entry-plan";
import { KIND_LABEL, Money, QuantityChip } from "./entry-parts";

const EXAMPLES = [
  "Received 20 bags of rice",
  "Sold 3 soap at 20 cedis each",
  "Ama owes me 50 cedis for sugar",
  "Paid shop rent 300 cedis",
];

interface Props {
  initialText?: string;
  onInitialUsed?: () => void;
  /** Larger heading when the composer is the page's main job. */
  headingLevel?: "h1" | "h2";
}

export function TransactionComposer({ initialText, onInitialUsed, headingLevel = "h2" }: Props) {
  const entry = useTransactionEntry();
  const { text, setText, review, phase, busy, error, info, saved, queued } = entry;
  const textareaId = useId();
  const helpId = useId();
  const reviewRef = useRef<HTMLDivElement>(null);
  const Heading = headingLevel;

  useEffect(() => {
    if (initialText) { setText(initialText); onInitialUsed?.(); }
  }, [initialText, setText, onInitialUsed]);

  // Move attention to the review once it arrives (keyboard and screen readers).
  useEffect(() => {
    if (review) reviewRef.current?.focus({ preventScroll: false });
  }, [review]);

  const reviewing = phase === "answering" || phase === "ready" || (busy === "review" && !!review);
  const lockedText = !!review || !!busy;

  return (
    <section aria-labelledby={`${textareaId}-h`} className="rounded-xl border bg-card p-4 shadow-panel sm:p-5">
      <Heading id={`${textareaId}-h`} className="font-display text-2xl font-bold leading-tight sm:text-[1.75rem]">
        What happened today?
      </Heading>
      <p id={helpId} className="mt-1 text-sm text-muted-foreground">
        Write it the way you would say it. You check every entry before it is saved.
      </p>

      {queued.length > 0 && !review && (
        <div className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm">
          <p className="flex items-center gap-2 font-semibold text-amber-900">
            <Smartphone className="h-4 w-4" aria-hidden /> {queued.length === 1 ? "1 entry was" : `${queued.length} entries were`} kept on this phone while offline
          </p>
          <p className="mt-1 text-amber-900">They have not been saved. Review each one before saving.</p>
          <ul className="mt-2 space-y-2">
            {queued.slice(0, 5).map((q) => (
              <li key={q.id} className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1 break-words">“{q.rawText}”</span>
                <Button size="sm" variant="outline" onClick={() => entry.reviewQueued(q)}>Review</Button>
                <Button size="sm" variant="ghost" onClick={() => entry.discardQueued(q.id)}>Discard</Button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="mt-4">
        <label htmlFor={textareaId} className="sr-only">Describe what happened in your business</label>
        <Textarea
          id={textareaId}
          aria-describedby={helpId}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="e.g. Received 234 bags of gari, sold 34 soap for 170 cedis"
          rows={3}
          aria-invalid={text.length > MAX_ENTRY_TEXT}
          readOnly={lockedText}
          className={cn("text-base", lockedText && "bg-muted/60 text-muted-foreground")}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && phase === "writing") { e.preventDefault(); entry.runReview(); }
          }}
        />
        <p className={cn("mt-1 text-right text-xs text-muted-foreground", text.length > MAX_ENTRY_TEXT && "text-destructive")}>
          {text.length.toLocaleString()} / {MAX_ENTRY_TEXT.toLocaleString()} characters{text.length > MAX_ENTRY_TEXT ? " — shorten this entry before reviewing; your text is kept." : ""}
        </p>
        {!text && !review && (
          <div className="mt-2 flex flex-wrap gap-2" aria-label="Examples">
            {EXAMPLES.map((ex) => (
              <button key={ex} type="button" onClick={() => setText(ex)}
                className="min-h-11 rounded-lg border border-dashed border-foreground/20 px-3 text-left text-sm text-muted-foreground hover:border-primary hover:text-foreground sm:min-h-9">
                {ex}
              </button>
            ))}
          </div>
        )}
      </div>

      {phase === "writing" || (busy === "review" && !review) ? (
        <Button className="mt-4 h-12 w-full text-base" onClick={entry.runReview} disabled={!text.trim() || text.length > MAX_ENTRY_TEXT || !!busy}>
          {busy === "review" ? <><Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Reading your entry…</> : "Review entry"}
        </Button>
      ) : null}

      {reviewing && review && (
        <div ref={reviewRef} tabIndex={-1} className="mt-5 outline-none [&:focus-visible]:outline-none" aria-live="polite">
          <ReviewList review={review} notes={entry.notes} answers={entry.answers} setAnswer={entry.setAnswer} disabled={!!busy} />
          <div className="mt-4 flex flex-col gap-2 sm:flex-row-reverse">
            {review.ready ? (
              <Button className="h-12 w-full text-base sm:w-auto sm:flex-1" onClick={entry.save} disabled={!!busy}>
                {busy === "save" ? <><Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Saving…</>
                  : `Save ${review.actions.length === 1 ? "entry" : `${review.actions.length} entries`}`}
              </Button>
            ) : (
              <Button className="h-12 w-full text-base sm:w-auto sm:flex-1" onClick={entry.runReview} disabled={!!busy}>
                {busy === "review" ? <><Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Checking…</> : "Update review"}
              </Button>
            )}
            <Button variant="outline" className="h-12" onClick={entry.editMessage} disabled={!!busy}>
              <PencilLine className="h-4 w-4" aria-hidden /> Edit message
            </Button>
          </div>
          {!review.ready && <p className="mt-2 text-xs text-muted-foreground">Nothing is saved until every question is answered and you press save.</p>}
        </div>
      )}

      {saved && (
        <div role="status" className="mt-5 rounded-lg border border-primary/30 bg-accent p-4">
          <p className="flex items-center gap-2 font-semibold text-accent-foreground">
            <CheckCircle2 className="h-5 w-5" aria-hidden />
            {saved.replayed ? "Already saved earlier" : `Saved ${saved.transactions.length === 1 ? "1 entry" : `${saved.transactions.length} entries`}`}
          </p>
          <ul className="mt-2 space-y-1 text-sm">
            {saved.transactions.map((t) => (
              <li key={t.id} className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span>{KIND_LABEL[t.type]} · {t.productName ?? t.customerName ?? t.rawText}</span>
                <span className="flex items-center gap-2">
                  {t.quantity !== null && <QuantityChip quantity={t.quantity} unit={t.unit ?? undefined} />}
                  {t.type === "stock_adjustment" ? <span className="text-muted-foreground">{t.adjustmentReason}</span>
                    : t.type === "stock_purchase" && t.amount === 0 ? <span className="text-muted-foreground">cost not given</span> : <Money amount={t.amount} type={t.type} />}
                </span>
              </li>
            ))}
          </ul>
          {saved.untrackedProducts.length > 0 && (
            <p className="mt-2 text-xs text-muted-foreground">Stock isn&apos;t tracked for {saved.untrackedProducts.join(", ")}. Record stock received to start tracking it.</p>
          )}
          <Button variant="outline" size="sm" className="mt-3 h-11" onClick={entry.undoSaved} disabled={!!busy}>
            {busy === "undo" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <RotateCcw className="h-4 w-4" aria-hidden />} Undo
          </Button>
        </div>
      )}

      {info && <p role="status" className="mt-3 text-sm text-muted-foreground">{info}</p>}
      {error && (
        <p role="alert" className="mt-3 flex gap-2 rounded-lg bg-destructive/10 p-3 text-sm text-destructive">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> <span>{error}</span>
        </p>
      )}
    </section>
  );
}

function ReviewList({ review, notes, answers, setAnswer, disabled }: {
  review: EntryReview; notes: string[]; answers: Record<number, string>;
  setAnswer: (i: number, v: string) => void; disabled: boolean;
}) {
  const indexed = review.questions.map((q, i) => ({ q, i }));
  const general = indexed.filter(({ q }) => q.action === null);
  return (
    <div>
      <h3 className="text-sm font-semibold">
        {review.ready ? "Check before saving" : `${review.questions.length === 1 ? "1 detail" : `${review.questions.length} details`} needed`}
      </h3>
      <ol className="mt-2 divide-y rounded-lg border">
        {review.actions.map((a, index) => (
          <ActionRow key={index} action={a} index={index}
            questions={indexed.filter(({ q }) => q.action === index)} answers={answers} setAnswer={setAnswer} disabled={disabled} />
        ))}
      </ol>
      {general.length > 0 && (
        <div className="mt-3 space-y-3">
          {general.map(({ q, i }) => <QuestionField key={i} question={q} index={i} value={answers[i] ?? ""} onChange={setAnswer} disabled={disabled} />)}
        </div>
      )}
      {review.ignored.length > 0 && <p className="mt-2 text-xs text-muted-foreground">Not recorded: {review.ignored.join(", ")}</p>}
      {notes.map((n) => <p key={n} className="mt-2 text-xs text-muted-foreground">{n}</p>)}
    </div>
  );
}

function ActionRow({ action: a, index, questions, answers, setAnswer, disabled }: {
  action: ReviewedAction; index: number; questions: Array<{ q: ReviewQuestion; i: number }>;
  answers: Record<number, string>; setAnswer: (i: number, v: string) => void; disabled: boolean;
}) {
  return (
    <li className="p-3">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-xs font-semibold text-muted-foreground">
          <span className="sr-only">Entry {index + 1}: </span>{KIND_LABEL[a.type]}
        </span>
        <span className="shrink-0 text-right">
          {a.type === "stock_adjustment" ? <span className="text-xs font-semibold text-muted-foreground">{a.adjustmentReason === "counted" ? "new count" : a.adjustmentReason ?? "reason?"}</span>
            : a.amount !== null ? <Money amount={a.amount} type={a.type} className="text-lg" />
            : a.type === "stock_purchase" && a.costSkipped ? <span className="text-xs text-muted-foreground">cost not given</span>
            : <span className="rounded-md bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900">amount?</span>}
        </span>
      </div>
      <p className="mt-0.5 break-words font-display text-lg font-bold leading-snug">{a.productName ?? a.customerName ?? a.sourceText}</p>
      <div className="mt-1 flex flex-wrap items-center gap-2 text-sm">
        {a.quantity !== null && <QuantityChip quantity={a.quantity} unit={a.unit} />}
        {a.unitPrice !== null && a.quantity !== null && <span className="text-muted-foreground">at {formatMoney(a.unitPrice)} each</span>}
        {a.customerName && a.productName && <span className="text-muted-foreground">{a.customerName}</span>}
      </div>
      <p className="mt-1 break-words text-xs text-muted-foreground">From “{a.sourceText.split(" · ")[0]}”</p>
      {questions.length > 0 && (
        <div className="mt-3 space-y-3">
          {questions.map(({ q, i }) => <QuestionField key={i} question={q} index={i} value={answers[i] ?? ""} onChange={setAnswer} disabled={disabled} />)}
        </div>
      )}
    </li>
  );
}

function QuestionField({ question, index, value, onChange, disabled }: {
  question: ReviewQuestion; index: number; value: string; onChange: (i: number, v: string) => void; disabled: boolean;
}) {
  const id = useId();
  const stock = question.field === "stock";
  return (
    <div className={cn("border-l-4 pl-3", stock ? "border-destructive" : "border-secondary")}>
      <label htmlFor={id} className="block text-sm font-medium">{question.text}</label>
      {!stock && (
        <input id={id} value={value} disabled={disabled} onChange={(e) => onChange(index, e.target.value)}
          maxLength={200} autoComplete="off"
          className="mt-1.5 h-11 w-full rounded-lg border border-input bg-card px-3 text-base outline-none focus:border-primary focus:ring-2 focus:ring-primary/25"
          placeholder={question.field === "unit" ? "e.g. bags" : question.field === "amount" || question.field === "currency" || question.field === "cost" ? "e.g. 170 cedis" : "Your answer"} />
      )}
      {question.field === "cost" && (
        <button type="button" disabled={disabled} onClick={() => onChange(index, "I don't know the cost, skip it")}
          className="mt-2 inline-flex h-11 items-center rounded-lg border px-3 text-sm font-medium text-muted-foreground hover:text-foreground">
          I don&apos;t know — skip
        </button>
      )}
      {stock && <p className="mt-1 text-xs text-muted-foreground">Edit the message to fix the quantity, or record the stock you received first.</p>}
    </div>
  );
}
