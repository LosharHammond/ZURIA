/**
 * Production wiring for the shared conversation turn: Firestore state,
 * Groq interpretation, the atomic ledger and the existing report formatters.
 */

import { commitEntry, previewEntry, reverseEntry, replayCommittedEntry } from "@/lib/ledger/firestore";
import { loadEntryContext } from "@/lib/transactions/load-context";
import { interpretMessage } from "@/lib/transactions/interpret-entry";
import { getTodayTransactions } from "@/lib/whatsapp/session";
import { consumeRetrieval } from "@/lib/billing/retrievals";
import { parsePaymentClaim, recordPaymentClaim, subscriptionLinks } from "./billing";
import { runQuery } from "./queries";
import { firestoreStateStore } from "./store";
import type { TurnDeps, TurnInput } from "./turn";

const channelName = (input: TurnInput) => (input.channel === "telegram" ? "Telegram" : "WhatsApp") as "Telegram" | "WhatsApp";

export function productionDeps(lock: TurnDeps["lock"]): TurnDeps {
  return {
    store: firestoreStateStore,
    loadContext: loadEntryContext,
    replay: replayCommittedEntry,
    // WhatsApp (Twilio) needs a reply within 15 s; keep interpretation well inside it.
    interpret: (input) => interpretMessage(input, 12_000),
    commit: (input) => commitEntry(input),
    reverse: (input) => reverseEntry(input),
    preview: (input) => previewEntry(input),
    query: (kind, input) => runQuery(kind, { user: input.user, business: input.business, plan: input.plan }),
    subscribe: (input) => subscriptionLinks(input.user.id, input.user.phoneNumber, input.business.name, input.user.ownerName, input.plan),
    paymentClaim: async (text, input) => {
      const claim = parsePaymentClaim(text);
      if (!claim) return null;
      return recordPaymentClaim(claim.plan, input.user.id, input.user.ownerName, input.user.phoneNumber, input.business.name, claim.annual, input.plan, channelName(input));
    },
    todayTransactions: getTodayTransactions,
    retrieve: (user, plan) => consumeRetrieval(user.id, plan),
    lock,
  };
}
