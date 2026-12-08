/**
 * Per-chat conversation state for Telegram and WhatsApp: the entry being
 * prepared (draft), the last saved entry (for undo) and a short history.
 * Server-only; Firestore rules deny all client access to this collection.
 */

import { getAdminDb } from "@/lib/firebase/admin";
import { collections } from "@/lib/firebase/collections";
import type { EntryPlan } from "@/lib/transactions/entry-plan";

export type Channel = "telegram" | "whatsapp";

export interface Draft {
  /** Also the idempotency request ID used when this draft is saved. */
  id: string;
  /** Original message followed by the owner's answers. */
  lines: string[];
  plan: EntryPlan | null;
  questions: string[];
  status: "clarifying" | "confirming" | "submitting";
  createdAt: string;
  updatedAt: string;
}

export interface SavedEntryRef {
  entryId: string;
  transactionIds: string[];
  summary: string;
  savedAt: string;
  /** Request ID for undoing this entry; fixed so a repeated YES undoes once. */
  undoRequestId: string;
}

export interface ConversationState {
  channel: Channel;
  key: string;
  userId: string;
  businessId: string;
  draft: Draft | null;
  lastEntry: SavedEntryRef | null;
  undoPending: boolean;
  history: Array<{ role: "owner" | "zuria"; text: string; at: string }>;
  version: number;
  updatedAt: string;
}

/** Drafts older than this are dropped rather than resumed. */
export const DRAFT_TTL_MS = 6 * 60 * 60 * 1000;
const HISTORY_LIMIT = 8;

export interface StateStore {
  load(channel: Channel, key: string, userId: string, businessId: string): Promise<ConversationState>;
  /** Saves only if nobody else saved since `loaded.version`. */
  save(next: ConversationState): Promise<boolean>;
}

const docId = (channel: Channel, key: string) => `${channel}_${key.replace(/[^\w+-]/g, "_")}`;

export function freshState(channel: Channel, key: string, userId: string, businessId: string): ConversationState {
  return {
    channel, key, userId, businessId, draft: null, lastEntry: null, undoPending: false,
    history: [], version: 0, updatedAt: new Date(0).toISOString(),
  };
}

export function withHistory(state: ConversationState, owner: string, reply: string): ConversationState["history"] {
  const at = new Date().toISOString();
  return [...state.history, { role: "owner" as const, text: owner.slice(0, 400), at }, { role: "zuria" as const, text: reply.slice(0, 400), at }]
    .slice(-HISTORY_LIMIT);
}

export const firestoreStateStore: StateStore = {
  async load(channel, key, userId, businessId) {
    const snap = await getAdminDb().collection(collections.conversationStates).doc(docId(channel, key)).get();
    const fresh = freshState(channel, key, userId, businessId);
    if (!snap.exists) return fresh;
    const data = snap.data() as ConversationState;
    // A different account on this chat (re-linked phone/Telegram) never sees old state.
    if (data.userId !== userId || data.businessId !== businessId) return { ...fresh, version: data.version ?? 0 };
    const draft = data.draft && Date.now() - new Date(data.draft.updatedAt).getTime() < DRAFT_TTL_MS ? data.draft : null;
    return { ...fresh, ...data, draft, history: data.history ?? [] };
  },

  async save(next) {
    const db = getAdminDb();
    const ref = db.collection(collections.conversationStates).doc(docId(next.channel, next.key));
    return db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const current = snap.exists ? ((snap.data() as ConversationState).version ?? 0) : 0;
      if (current !== next.version) return false;
      tx.set(ref, JSON.parse(JSON.stringify({ ...next, version: next.version + 1, updatedAt: new Date().toISOString() })));
      return true;
    });
  },
};

export async function clearConversation(channel: Channel, key: string): Promise<void> {
  await getAdminDb().collection(collections.conversationStates).doc(docId(channel, key)).delete().catch(() => {});
}
