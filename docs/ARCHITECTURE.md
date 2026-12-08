# How ZURIA records an entry

One fast flow serves the website, Telegram and WhatsApp. The owner sends a
short note; clear entries save automatically with Undo. Interpretation and
deterministic financial validation still happen on the server.

```
 owner's words + business facts ──► Groq ──► validation ──► atomic commit ──► Saved / Undo
                                              │
                                       one short question, only if needed
```

## 1. Interpret — Groq only

`interpretMessage()` sends the draft text (original message plus any answer
lines), the questions already asked, and for chats a short history to Groq
with **strict JSON-schema output** (`planJsonSchema`). The model proposes:

- `kind`: record, query (reports), command (help, undo, YES/NO…), or chat;
- `clauses`: the message split into exact substrings with a role;
- `actions`: typed actions that point at the clauses they came from, with
  `quantity`/`unit` kept apart from `amount`/`unitPrice`;
- `questions` for anything ambiguous.

Timeouts and retries are bounded (`groqStructured`: 2 attempts inside a
12–14 s deadline; 429 and auth errors are not retried). On any failure the
caller shows a clear message, keeps the draft and saves nothing. There is no
rule-based fallback.

## 2. Review — deterministic

`reviewPlan(text, plan)` checks the proposal against the owner's own words
and turns every problem into a question:

- every clause must be found in the text, in order; uncovered words other
  than linking words become a question; every action/detail clause must be
  used — nothing is silently dropped;
- numbers must be written in the action's own clauses or be a verified usual
  selling price for that exact business item and unit; one written
  number cannot be both a count and money;
- a number written before the item or a unit ("sold 34 soap", "add 45 oil")
  is a count, never money, whatever its size;
- totals from unit prices are computed here (3 × GH₵20 = GH₵60);
- money is GHS only; foreign currency is never relabelled;
- quick recording uses a uniquely matching known unit; a new stock item's
  unstated unit remains unknown. Conflicting known units need one choice.
  Units are never converted (`gari (kg)` and `gari (bags)` stay separate);
- debts and loans need a named person from the message;
- ordinary cash change already returned is not a separate expense. Ambiguous
  unpaid change or another financial meaning still needs clarification.

Only a validated plan with no unresolved questions can be saved. The normal
web `record` operation never accepts a client-generated plan or catalogue.
`load-context.ts` reads this business's catalogue, names and recent sales;
saved prices take precedence over recent prices. Obvious spelling variants
are verified against the literal mention and a unique known product. The
owner's original text stays on the transaction.

Missing stock cost is optional: quantities can be recorded now, with unknown
cost and incomplete profit. No zero cost or price is invented. The old
`review`/`save` operations remain available for older clients with their
stricter explicit-review policy.

An uncertain send is resolved from its receipt before another model call.
Receipt text digests bind retries to the original text. Chat turns reserve
the draft's idempotency ID before committing, using conversation-state version
checks. Clear entries auto-save; the chat `undo` command reverses immediately.

## 3. Commit — atomic ledger

`lib/ledger/core.ts` holds the business rules as pure functions
(`applyEntry`, `reverseTransactions`); `lib/ledger/firestore.ts` runs them
inside one Firestore transaction:

1. read the idempotency receipt and the business; require
   `business.ownerId === uid` (registered businesses use `ownerId`, see
   `types/domain.ts`);
2. read stock, debts and loans for the business (plus the deterministic IDs
   new records would use, so concurrent creators conflict and retry);
3. apply all actions; any failure (insufficient stock, overpayment,
   ambiguous duplicate records) rejects the whole entry — zero partial
   effects;
4. write transactions, balances and the receipt together.

The receipt key is `sha256(uid:requestId)`. Retries, webhook redeliveries
and double-clicks reuse the request ID and get the original result; a new
request with identical text is a new entry. Undo (`reverseEntry`) is also
atomic and idempotent, keeps the transactions (marked `deleted`), restores
balances, and refuses impossible reversals (e.g. undoing a delivery whose
goods were already sold). All readers exclude `deleted` transactions.

Stock received without a price is saved with amount 0: it changes stock,
never cash totals. A sale of a product with no stock record is saved and
reported as "stock not tracked"; a sale of a tracked product can never take
stock below zero.

## 4. Books — accounting from the same entries

`lib/accounting/journal.ts` turns every saved transaction into double-entry
journal lines (chart of accounts: cash, mobile money, bank, customers owe
you, loans given, stock at cost; suppliers owed, loans taken, tax owed;
owner's money in/out; sales, other income, refunds; cost of goods sold,
stock losses, goods bought, expenses, rent and bills, wages, taxes). The
journal is derived, never stored, so history recorded before this module
balances too. `lib/accounting/reports.ts` builds profit and loss, balance
sheet, money per account (cash flow), trial balance, stock valuation,
profit per product, tax summary and customer/supplier statements.

Inventory costing (in the ledger core):

- stock received **with a cost** adds to the item's `costedQuantity` /
  `costedValue` (weighted average cost);
- stock received **without a cost** (the owner said "skip") adds quantity
  only;
- sales, credit sales and losses take costed units first at average cost;
  any units without a cost mark the entry `cogsIncomplete`, and reports say
  profit is incomplete instead of inventing a cost;
- each transaction records the exact cost and stock change it caused, so
  undo restores the cost base exactly.

Entry kinds added: `credit_purchase` (goods/services bought on credit →
"You owe suppliers"), `supplier_payment` (cannot exceed what is owed),
`stock_adjustment` (damaged / expired / used / missing / found / counted;
never moves money; cannot take stock below zero). A `debt` with goods is a
credit sale: it reduces stock and counts as a sale now, and as money in
when repaid. Payment method is kept only when written ("by momo", "bank");
otherwise cash.

Tax: when the business is VAT-registered (Profile → Tax), sale amounts are
treated as tax-inclusive and the tax part (`taxAmount`) is stored on each
sale at save time; tax payments reduce "Tax owed". Ghana's effective rate
from 1 January 2026 is 20% (VAT 15% + NHIL 2.5% + GETFund 2.5%). Input-tax
credits are not computed.

Plans limit **retrievals** (reports, statements, exports, chat reports),
never entries: `lib/billing/retrievals.ts` counts them atomically on the
user document (free 15/day, Growth 500/month, Pro unlimited). The dashboard's
own "today" figures are read directly and are not counted.

Receipts, invoices and statements are shared through signed, expiring
links (`/share/<token>`, HMAC with `AUTH_SESSION_SECRET`, 90 days); a token
names exactly one receipt or one statement.

## Channels

| | Website | Telegram | WhatsApp (Twilio sandbox) |
|---|---|---|---|
| Identity | Firebase ID token | chat linked by phone + PIN (`telegram_links`) | phone + PIN session (`whatsapp_sessions`) |
| Entry point | `POST /api/transactions/entry` (`record`/`undo`; legacy `review`/`save`) | `lib/telegram/handler.ts` | `lib/whatsapp/handler.ts` |
| Shared code | review + ledger | `lib/conversation/turn.ts` | `lib/conversation/turn.ts` |
| Request ID | browser UUID kept across retries | draft ID | draft ID |
| Webhook dedupe | — | `update_id` | `MessageSid` |

`handleTurn()` keeps a per-chat draft in `conversation_states`: answers are
appended to the same draft, a complete entry saves immediately, and while
questions are open "yes"/"no" are treated as answers (only *cancel*
discards). A small fixed menu (yes/no/cancel, help, undo, lock, balance,
debts, loans, stock, reports, subscribe) works without Groq. Reports are
built from stored records by the existing formatters; the model never writes
figures, and chat replies that claim saving or quote amounts are replaced.

## Removed

The previous rule-based engine — intent classifier, response engine,
multi-intent parser, Ghanaian normaliser, shadow learner, engine guard,
confidence tiers, parser learning, AI orchestrator/pipeline, ontology,
emotional/voice layers, the 2,500-line transaction parser and its
regression baselines — has been deleted, not wrapped. Browser-side ledger
writes and the automatic offline-queue upload were also removed: entries
kept on a phone by older versions are offered for review instead.

## Data stores added

- `entry_receipts/{sha256}` — idempotency receipts for entries and undos.
- `conversation_states/{channel}_{chat}` — chat drafts, last entry, history.
- `suppliers/{id}` — what the business owes each supplier (read by the owner, written by the server).
- Business fields `tax`, `phone`, `taxId`; inventory fields `unit`, `costedQuantity`, `costedValue`, `sellingPrice`; user fields `retrieval*`.

Both are server-only; the default deny rule covers them.
