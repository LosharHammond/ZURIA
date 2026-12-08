# ZURIA

ZURIA helps small businesses in Ghana keep their books: stock in and out at
cost, sales, expenses, customer debts, suppliers, loans and tax — written in
plain language on the web app, Telegram or WhatsApp (Twilio sandbox). Every
clear entry is recorded as soon as it is sent, with a short receipt and Undo.
Groq handles spelling mistakes and shorthand. Known units and selling prices
come from the owner's stock list or recent sales; only genuinely missing
financial information needs a short answer. From the same
entries ZURIA produces profit and loss, a balance sheet, cash / mobile money
/ bank balances, stock value, statements, receipts and CSV exports for an
accountant. Recording is unlimited on every plan; plans limit reports.

- Next.js 15 (App Router) on Vercel — production: https://zuria.vercel.app
- Firebase Auth (phone + PIN) and Firestore
- Groq for reading messages — the only language service (see below)

How the pieces fit together: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Run locally

```bash
npm ci
cp .env.example .env.local   # fill in Firebase web + Admin values
npm run dev                  # http://localhost:3000
```

Environment (see `.env.example` for the full list):

| Variable | Needed for |
|---|---|
| `NEXT_PUBLIC_FIREBASE_*` | Browser sign-in and reading records |
| `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY` | Server: saving entries, webhooks |
| `GROQ_API_KEY` | Reading messages. Production/Preview keys are in Vercel. Use a **separate local key** in `.env.local`; never commit it or put it in `NEXT_PUBLIC_*`. |
| `GROQ_ADVANCED_MODEL` | Model for entry interpretation (default `openai/gpt-oss-120b`) |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET` | Telegram bot |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_WHATSAPP_NUMBER` | WhatsApp sandbox |
| `AUTH_SESSION_SECRET` | Signed session cookie (required in production) |

Without `GROQ_API_KEY` the app still runs: reports, help and undo work, and
new entries show "ZURIA can't read messages right now — nothing was saved".
It never falls back to guessing.

### Groq models and cost

`openai/gpt-oss-120b` and `openai/gpt-oss-20b` are open-weight models hosted
by Groq (not the OpenAI API). Groq's docs list both as production models
with strict JSON-schema structured output. Whether use is free depends on
the **Groq account's plan and quotas**, not on the model ID; this code never
upgrades billing. Groq's published base limits for these models are small
(on the order of 30 requests/min and 8K tokens/min); a busy account can hit
them, in which case owners see "ZURIA is busy — try again in a minute" and
nothing is saved. Check the account's limits page before launch.

## Checks

```bash
npm test               # unit + integration tests (mocked Groq, in-memory Firestore mock)
npm run typecheck
npm run lint
npm run build
npm run test:emulator  # ledger against the real Firestore emulator (needs Java)
```

The in-memory Firestore used by `npm test` is a **mock** that models
transactions and contention; it is not Firestore. `npm run test:emulator`
runs the ledger against the official emulator.

## Data safety

- Ledger records (transactions, stock, debts, loans) are written **only on
  the server**, atomically, with idempotency receipts. Firestore rules deny
  client writes to them — deploy `firestore.rules` with this release.
- Undo keeps records (marked `deleted`) and restores balances; nothing is
  hard-deleted.
- `npm run audit:quantity-money` lists **for review only** existing entries
  whose amount looks like a quantity (the old "sold 34 soap" → GH₵34 bug).
  It changes nothing.

## UI preview

`/ui-preview` (development only) renders the signed-in screens with sample
data and a simulated server, for checking layouts at phone widths. It returns
404 in production unless `ZURIA_UI_PREVIEW=1`.
