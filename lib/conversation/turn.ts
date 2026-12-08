/**
 * One conversation turn for Telegram and WhatsApp. Channel handlers resolve
 * identity (PIN, session, linking) and then call `handleTurn`; everything
 * after that is identical on both channels and matches the website:
 *
 *   message → Groq interpretation with shop facts → validation → atomic save
 *     → one short question only when needed → answer merges into the draft
 *     → saved receipt → optional undo → atomic reversal
 *
 * Clear messages save immediately. A draft with open questions is never
 * partly saved; uncertain retries reuse the reserved receipt key.
 */

import { randomUUID } from "node:crypto";
import { LedgerError } from "@/lib/ledger/core";
import type { CommitResult, ReverseResult } from "@/lib/ledger/firestore";
import { interpretMessage, failureMessage, type InterpretInput, type InterpretResult } from "@/lib/transactions/interpret-entry";
import { draftText, reviewPlan, toLedgerActions, MAX_ENTRY_TEXT, MAX_ENTRY_DRAFT, type Command, type EntryReview, type QueryKind } from "@/lib/transactions/entry-plan";
import { fmtHelp } from "@/lib/whatsapp/formatter";
import { retrievalLimitMessage, type RetrievalResult } from "@/lib/billing/retrievals";
import type { AppUser, Business, SubscriptionPlan, Transaction } from "@/types/domain";
import { describeEntry, fmtQuestions, fmtReview, fmtSaved, safe } from "./format";
import { withHistory, type Channel, type ConversationState, type StateStore } from "./store";
import { EMPTY_ENTRY_CONTEXT, type EntryBusinessContext } from "@/lib/transactions/business-context";

export interface TurnInput {
  channel: Channel;
  /** Chat identity: Telegram chat ID or WhatsApp phone. */
  key: string;
  user: AppUser;
  business: Business;
  plan: SubscriptionPlan;
  text: string;
}

export interface TurnDeps {
  store: StateStore;
  loadContext?: (businessId: string) => Promise<EntryBusinessContext>;
  replay?: (input: { uid: string; businessId: string; requestId: string; text: string }) => Promise<CommitResult | null>;
  interpret: (input: InterpretInput) => Promise<InterpretResult>;
  commit: (input: { uid: string; businessId: string; requestId: string; text: string; actions: ReturnType<typeof toLedgerActions>; channel: Channel }) => Promise<CommitResult>;
  reverse: (input: { uid: string; businessId: string; requestId: string; transactionIds: string[] }) => Promise<ReverseResult>;
  preview: (input: { uid: string; businessId: string; actions: ReturnType<typeof toLedgerActions>; channel: Channel }) => Promise<{ ok: true; untrackedProducts: string[] } | { ok: false; message: string }>;
  query: (kind: QueryKind, input: TurnInput) => Promise<string>;
  subscribe: (input: TurnInput) => Promise<string>;
  paymentClaim: (text: string, input: TurnInput) => Promise<string | null>;
  todayTransactions: (businessId: string) => Promise<Transaction[]>;
  /** Counts a report retrieval against the plan; entries are never limited. */
  retrieve: (user: AppUser, plan: SubscriptionPlan) => Promise<RetrievalResult>;
  lock: (input: TurnInput) => Promise<void>;
}

export interface TurnResult {
  reply: string;
  /** For logging/tests: what happened. */
  outcome: "asked" | "review" | "saved" | "cancelled" | "undo_prompt" | "undone" | "query" | "command" | "chat" | "error" | "busy" | "limit";
}

// ─── Fixed command words ─────────────────────────────────────────────────────
// These are menu commands advertised in the help message, matched exactly.
// They keep the core actions (yes/no, reports, help) working even when the
// language service is unavailable. Everything else goes to Groq.

const EXACT: Record<string, { command?: Command; query?: QueryKind }> = {
  yes: { command: "confirm" }, y: { command: "confirm" }, yeah: { command: "confirm" }, yep: { command: "confirm" },
  ok: { command: "confirm" }, okay: { command: "confirm" }, save: { command: "confirm" }, "save it": { command: "confirm" },
  confirm: { command: "confirm" }, retry: { command: "confirm" }, correct: { command: "confirm" }, "yes save": { command: "confirm" }, "yes please": { command: "confirm" },
  no: { command: "cancel" }, n: { command: "cancel" }, cancel: { command: "cancel" }, stop: { command: "cancel" },
  discard: { command: "cancel" }, "no cancel": { command: "cancel" }, "/cancel": { command: "cancel" },
  help: { command: "help" }, "/help": { command: "help" }, menu: { command: "help" },
  undo: { command: "undo" }, "/undo": { command: "undo" },
  lock: { command: "lock" }, logout: { command: "lock" }, "/lock": { command: "lock" },
  subscribe: { command: "subscribe" }, upgrade: { command: "subscribe" }, plans: { command: "subscribe" }, "/subscribe": { command: "subscribe" },
  balance: { query: "summary" }, summary: { query: "summary" }, today: { query: "summary" }, report: { query: "summary" }, "/balance": { query: "summary" },
  debts: { query: "debts" }, "/debts": { query: "debts" }, "who owes me": { query: "debts" },
  loans: { query: "loans" }, "/loans": { query: "loans" },
  stock: { query: "stock" }, inventory: { query: "stock" }, "/stock": { query: "stock" },
  "weekly report": { query: "weekly_report" }, week: { query: "weekly_report" }, "/week": { query: "weekly_report" },
  "monthly report": { query: "monthly_report" }, month: { query: "monthly_report" }, "/month": { query: "monthly_report" },
  dashboard: { query: "full_dashboard" }, "full dashboard": { query: "full_dashboard" },
  referral: { query: "referral" }, "/referral": { query: "referral" },
  profit: { query: "profit" }, "/profit": { query: "profit" }, "profit and loss": { query: "profit" },
  "balance sheet": { query: "balance_sheet" }, "/balancesheet": { query: "balance_sheet" },
  cash: { query: "accounts" }, accounts: { query: "accounts" }, "/cash": { query: "accounts" },
  suppliers: { query: "suppliers" }, "/suppliers": { query: "suppliers" }, "who i owe": { query: "suppliers" },
  "stock value": { query: "stock" },
};

export function exactCommand(text: string): { command?: Command; query?: QueryKind } | null {
  const key = text.toLowerCase().replace(/[.!?,]+$/g, "").replace(/\s+/g, " ").trim();
  return EXACT[key] ?? null;
}

const PENDING_REMINDER = "\n\n_Answer the last question to finish your entry, or send *cancel*._";

export async function handleTurn(input: TurnInput, deps: TurnDeps): Promise<TurnResult> {
  const text = input.text.trim();
  if (text.length > MAX_ENTRY_TEXT) return { reply: "That message is too long. Please send it in smaller parts. Nothing was saved.", outcome: "error" };
  const loaded = await deps.store.load(input.channel, input.key, input.user.id, input.business.id);
  let state: ConversationState = loaded;
  let expectedVersion = loaded.version;

  const finish = async (reply: string, outcome: TurnResult["outcome"], next: Partial<ConversationState> = {}): Promise<TurnResult> => {
    state = { ...state, ...next, history: withHistory(state, text, reply) };
    const saved = await deps.store.save({ ...state, version: expectedVersion });
    if (!saved) {
      return { reply: "I got two messages at the same time. Please send your last message again.", outcome: "busy" };
    }
    return { reply, outcome };
  };

  let exact = exactCommand(text);
  if (state.draft?.status === "submitting") {
    const resolved = await saveDraft(input, deps, state, finish);
    return resolved.outcome === "saved" && !exact && text !== state.draft.lines[state.draft.lines.length - 1]
      ? { ...resolved, reply: `${resolved.reply}\n\nThat confirmed the previous entry. Please send your new message again.` } : resolved;
  }
  // While questions are open, "yes"/"no" are answers to them, not save/cancel.
  if (state.draft?.status === "clarifying" && exact?.command && ["confirm", "cancel"].includes(exact.command)
    && !/^\/?(?:cancel|discard|stop)$/i.test(text.replace(/[.!]+$/, ""))) {
    exact = null;
  }

  // ── Waiting for an undo confirmation ───────────────────────────────────────
  if (state.undoPending && state.lastEntry) {
    if (exact?.command === "confirm") return undoLast(input, deps, state, finish);
    if (exact?.command === "cancel") return finish("👍 Kept. Nothing was changed.", "cancelled", { undoPending: false });
    state = { ...state, undoPending: false };
  }

  // ── Fixed commands ─────────────────────────────────────────────────────────
  if (exact?.command === "confirm" && state.draft?.status === "confirming") return saveDraft(input, deps, state, finish);
  if (exact?.command === "cancel") {
    if (state.draft) return finish("🗑️ Entry cancelled. Nothing was saved.", "cancelled", { draft: null });
    return finish("There's nothing waiting to cancel. Tell me what happened in your business anytime.", "command");
  }
  if (exact?.command === "confirm" && !state.draft) {
    return finish("There's nothing waiting to save. Tell me what happened, for example _sold 3 bags of rice for 360 cedis_.", "command");
  }
  if (exact) return runCommandOrQuery(exact, input, deps, state, finish);

  const claim = await deps.paymentClaim(text, input);
  if (claim) return finish(claim, "command");

  // ── Interpretation ─────────────────────────────────────────────────────────
  const lines = state.draft ? [...state.draft.lines, text] : [text];
  if (draftText(lines[0], lines.slice(1)).length > MAX_ENTRY_DRAFT) return finish("This entry is too long. Send *cancel*, then send it in smaller parts. Nothing was saved.", "error");
  const context = await deps.loadContext?.(input.business.id) ?? EMPTY_ENTRY_CONTEXT;
  const result = await deps.interpret({
    text: draftText(lines[0], lines.slice(1)),
    pendingQuestions: state.draft?.questions,
    history: state.history.map((h) => ({ role: h.role, text: h.text })),
    userId: input.user.id,
    quick: true, context,
  });
  if (!result.ok) {
    // The draft (if any) is kept exactly as it was; nothing is guessed.
    return finish(`⚠️ ${failureMessage(result.reason)}`, "error");
  }

  const { plan } = result;
  const review = plan.kind === "record" ? reviewPlan(draftText(lines[0], lines.slice(1)), plan, { quick: true, context }) : null;
  if (plan.kind === "command" && plan.command) {
    if (plan.command === "confirm") {
      if (state.draft?.status === "confirming") return saveDraft(input, deps, state, finish);
      if (state.undoPending) return undoLast(input, deps, state, finish);
    }
    if (plan.command === "cancel" && state.draft) return finish("🗑️ Entry cancelled. Nothing was saved.", "cancelled", { draft: null });
    return runCommandOrQuery({ command: plan.command }, input, deps, state, finish);
  }
  if (plan.kind === "query" && plan.query) return runCommandOrQuery({ query: plan.query }, input, deps, state, finish);
  if (plan.kind === "chat" || !review) {
    const reply = safeChat(plan.reply);
    return finish(state.draft ? reply + PENDING_REMINDER : reply, "chat");
  }

  const now = new Date().toISOString();
  const draft = {
    id: state.draft?.id ?? randomUUID(),
    lines,
    plan,
    questions: review.questions.map((q) => q.text),
    createdAt: state.draft?.createdAt ?? now,
    updatedAt: now,
  };

  if (!review.ready) {
    return finish(fmtQuestions(review), "asked", { draft: { ...draft, status: "clarifying" } });
  }

  const actions = toLedgerActions(review);
  const check = await deps.preview({ uid: input.user.id, businessId: input.business.id, actions, channel: input.channel });
  if (!check.ok) {
    const reply = `${fmtReviewHeader(review)}\n\n⚠️ ${safe(check.message)}\n\n_Send a correction, or *cancel*._`;
    return finish(reply, "asked", { draft: { ...draft, status: "clarifying", questions: [check.message] } });
  }
  const submitting = { ...draft, status: "submitting" as const };
  // Reserve the idempotency ID before any financial write. Competing messages
  // must not generate separate IDs and both post the same entry.
  const reserved = await deps.store.save({ ...state, draft: submitting, version: expectedVersion });
  if (!reserved) return { reply: "Another message is finishing. Send this one again in a moment.", outcome: "busy" };
  expectedVersion += 1;
  state = { ...state, draft: submitting, version: expectedVersion };
  return saveDraft(input, deps, state, finish, context);
}

function fmtReviewHeader(review: EntryReview): string {
  return fmtReview(review).split("\n\nReply *YES*")[0];
}

function safeChat(reply: string | null): string {
  const text = (reply ?? "").trim();
  // A chat reply must never claim a record was made or state figures.
  if (!text || /\b(?:saved|recorded|added|logged|noted)\b/i.test(text) || /(?:gh\s*₵|ghs|cedis?)\s*\d/i.test(text)) {
    return "I'm here to help. Tell me what happened in your business — sales, stock, expenses, debts or loans — or send *help*.";
  }
  return safe(text).slice(0, 700);
}

type Finish = (reply: string, outcome: TurnResult["outcome"], next?: Partial<ConversationState>) => Promise<TurnResult>;

async function saveDraft(input: TurnInput, deps: TurnDeps, state: ConversationState, finish: Finish, suppliedContext?: EntryBusinessContext): Promise<TurnResult> {
  const draft = state.draft!;
  let result: CommitResult;
  try {
    const prior = await deps.replay?.({ uid: input.user.id, businessId: input.business.id, requestId: draft.id, text: draft.lines.join("\n") });
    if (prior) result = prior;
    else {
      const context = suppliedContext ?? await deps.loadContext?.(input.business.id) ?? EMPTY_ENTRY_CONTEXT;
      const review = draft.plan ? reviewPlan(draftText(draft.lines[0], draft.lines.slice(1)), draft.plan, { quick: true, context }) : null;
      if (!review?.ready) return finish(review ? fmtQuestions(review) : "What happened?", "asked", { draft: { ...draft, status: "clarifying" } });
      result = await deps.commit({
        uid: input.user.id, businessId: input.business.id, requestId: draft.id,
        text: draft.lines.join("\n"), actions: toLedgerActions(review), channel: input.channel,
      });
    }
  } catch (error) {
    if (error instanceof LedgerError) {
      return finish(`⚠️ ${safe(error.message)}\n\n_Send a correction or *cancel*._`, "asked", { draft: { ...draft, status: "clarifying", questions: [error.message] } });
    }
    // Unknown failure: keep the draft; a repeated YES reuses the same request ID.
    return finish("I couldn't confirm that send. Reply *retry* to check it — it won't be added twice.", "error", { draft: { ...draft, status: "submitting" } });
  }
  const reply = fmtSaved({
    transactions: result.transactions, inventory: result.inventory, untrackedProducts: result.untrackedProducts,
    todayIn: 0, todayOut: 0, replayed: result.replayed,
  });
  return finish(reply, "saved", {
    draft: null,
    undoPending: false,
    lastEntry: {
      entryId: result.entryId, transactionIds: result.transactions.map((t) => t.id),
      summary: describeEntry(result.transactions), savedAt: new Date().toISOString(), undoRequestId: randomUUID(),
    },
  });
}

async function undoLast(input: TurnInput, deps: TurnDeps, state: ConversationState, finish: Finish): Promise<TurnResult> {
  const last = state.lastEntry!;
  try {
    await deps.reverse({ uid: input.user.id, businessId: input.business.id, requestId: last.undoRequestId, transactionIds: last.transactionIds });
  } catch (error) {
    if (error instanceof LedgerError) return finish(`⚠️ ${safe(error.message)}`, "error", { undoPending: false });
    return finish("⚠️ I couldn't confirm the undo. Reply *YES* again to retry safely.", "error");
  }
  return finish(`↩️ *Undone:* ${last.summary}\n\nStock and balances were restored. What actually happened?`, "undone", { undoPending: false, lastEntry: null });
}

async function runCommandOrQuery(
  cmd: { command?: Command; query?: QueryKind },
  input: TurnInput, deps: TurnDeps, state: ConversationState, finish: Finish,
): Promise<TurnResult> {
  const reminder = state.draft ? PENDING_REMINDER : "";
  if (cmd.query) {
    const allowed = await deps.retrieve(input.user, input.plan);
    if (!allowed.allowed) return finish(`🔒 ${retrievalLimitMessage(allowed)} Send *subscribe* to see plans.${reminder}`, "limit");
    return finish((await deps.query(cmd.query, input)) + reminder, "query");
  }
  switch (cmd.command) {
    case "help":
      return finish(fmtHelp(input.user.ownerName ?? "there", input.business.category, input.business.name, input.plan) + reminder, "command");
    case "subscribe":
      return finish((await deps.subscribe(input)) + reminder, "command");
    case "lock":
      await deps.lock(input);
      return finish("🔒 *Locked.* Send your 4-digit PIN anytime to continue.", "command", { draft: null, undoPending: false });
    case "undo":
      if (state.draft) return finish("🗑️ The entry you were preparing was dropped. Nothing was saved.", "cancelled", { draft: null });
      if (!state.lastEntry) {
        return finish("There's no recent entry from this chat to undo. You can undo older entries in the ZURIA app under *Records*.", "command");
      }
      return undoLast(input, deps, state, finish);
    case "confirm":
      if (state.draft) return finish(`This entry still needs details before saving:\n${state.draft.questions.map((q) => `• ${safe(q)}`).join("\n")}`, "asked");
      return finish("There's nothing waiting to save right now.", "command");
    case "cancel":
      return finish("There's nothing waiting to cancel.", "command");
    default:
      return finish("Send *help* to see what I can do.", "command");
  }
}

export { interpretMessage };
