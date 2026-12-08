/**
 * Plan limits apply to retrievals — reports, statements, exports and chat
 * reports — never to recording entries. Counters live on the user document
 * and are updated atomically on the server.
 */

import { getAdminDb } from "@/lib/firebase/admin";
import { collections } from "@/lib/firebase/collections";
import { SUBSCRIPTION_TIERS, type AppUser, type SubscriptionPlan } from "@/types/domain";

export interface RetrievalResult {
  allowed: boolean;
  limit: number | null;
  period: "daily" | "monthly" | null;
  used: number;
}

/** Ghana is on GMT all year, so UTC keys match local days. */
const dayKey = (now: Date) => now.toISOString().slice(0, 10);
const monthKey = (now: Date) => now.toISOString().slice(0, 7);

/** Pure check-and-count, used by the Firestore transaction below and by tests. */
export function countRetrieval(user: Partial<AppUser>, plan: SubscriptionPlan, now = new Date()) {
  const tier = SUBSCRIPTION_TIERS[plan] ?? SUBSCRIPTION_TIERS.free;
  const limit = tier.messageLimit;
  const period = tier.limitPeriod;
  const d = dayKey(now), m = monthKey(now);
  const dayCount = user.retrievalDayKey === d ? user.retrievalDayCount ?? 0 : 0;
  const monthCount = user.retrievalMonthKey === m ? user.retrievalMonthCount ?? 0 : 0;
  const used = period === "monthly" ? monthCount : dayCount;
  const allowed = limit === null || used < limit;
  return {
    result: { allowed, limit, period, used: allowed ? used + 1 : used } as RetrievalResult,
    update: allowed ? { retrievalDayKey: d, retrievalDayCount: dayCount + 1, retrievalMonthKey: m, retrievalMonthCount: monthCount + 1 } : null,
  };
}

export async function consumeRetrieval(userId: string, plan: SubscriptionPlan): Promise<RetrievalResult> {
  const db = getAdminDb();
  const ref = db.collection(collections.users).doc(userId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const { result, update } = countRetrieval((snap.data() ?? {}) as Partial<AppUser>, plan);
    if (update) tx.set(ref, update, { merge: true });
    return result;
  });
}

export function retrievalLimitMessage(r: RetrievalResult): string {
  const when = r.period === "monthly" ? "this month" : "today";
  return `You've used your ${r.limit} reports for ${when}. Recording entries is still unlimited. Reports reset ${r.period === "monthly" ? "on the 1st" : "at midnight"}, or upgrade for more.`;
}
