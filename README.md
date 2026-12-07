# ZURIA

ZURIA is an AI-assisted business memory MVP for African SMEs.

## Run locally

1. Copy `.env.example` to `.env.local` and add Firebase web app values.
2. Enable Firebase Authentication with Phone provider.
3. Create Firestore and deploy `firestore.rules` plus `firestore.indexes.json`.
4. Run:

```bash
npm install
npm run dev
```

Open `http://localhost:3000`.

## Core flows

- Phone OTP login with Firebase Auth.
- Onboarding for owner, business category, location, and language.
- Natural language transaction parser for sales, expenses, debts, repayments, and stock purchases.
- Firestore-backed transactions, debts, inventory, summaries, and notifications.
- IndexedDB offline queue with automatic sync when connectivity returns.
- Mobile-first dashboard with daily summary, charts, health score, debts, stock alerts, and smart reminders.

## Conversational AI: Groq

Telegram and the Twilio WhatsApp sandbox share Groq as their sole conversational
AI provider. Set `GROQ_API_KEY` on the server using a Groq **Free Plan** account.
The defaults are `openai/gpt-oss-20b` (fast) and `openai/gpt-oss-120b` (advanced);
these are open-weight models served by Groq, not the OpenAI API. Override them
with `GROQ_FAST_MODEL` / `GROQ_ADVANCED_MODEL` when needed.

There is no local/custom inference provider or alternate paid API in the
conversation provider selection. Transaction validation and ledger calculations
remain deterministic. Existing handler replies remain available for missing
credentials, quota exhaustion, or API outages. Help, onboarding and other
structured operational messages also keep their existing templates.

A model ID cannot enforce free billing: keep the Groq account on Free Plan.
Limits are shared across the account; see
[Groq's current limits](https://console.groq.com/docs/rate-limits).
Quota and authentication errors are not retried. Never expose the key in
`NEXT_PUBLIC_*` variables or commit a real key.

## Reviewing website entries

The dashboard and Transactions page review natural-language entries through the
server-side Groq API. Each action is shown separately before saving. Missing
prices and stock units require clarification. Stock receipts without a stated
cost change inventory without creating a cash expense.

Website entry review requires an internet connection. The message stays in the
entry box when review fails. Saving a reviewed group commits the transactions,
inventory, debts and loans together; retries reuse an idempotency receipt.
Measurements use separate inventory names (for example `gari (kg)` and
`gari (bags)`) and are never converted automatically.
