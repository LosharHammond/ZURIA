/**
 * Website save/undo entry points. The browser sends back the proposal it
 * reviewed; the server re-runs the deterministic review against the same
 * text (so a tampered or stale proposal cannot add numbers the owner did
 * not write) and commits through the shared atomic ledger.
 */

import { LedgerError } from "@/lib/ledger/core";
import { commitEntry, reverseEntry, type CommitResult, type ReverseResult } from "@/lib/ledger/firestore";
import { reviewPlan, ReviewMismatch, toLedgerActions, type EntryPlan } from "./entry-plan";

export { LedgerError as EntryError };

export async function saveReviewedEntry(input: {
  uid: string; businessId: string; requestId: string; text: string; plan: EntryPlan;
}): Promise<CommitResult> {
  let review;
  try {
    review = reviewPlan(input.text, input.plan);
  } catch (error) {
    if (error instanceof ReviewMismatch) throw new LedgerError("This entry no longer matches its review. Review it again. Nothing was saved.", "changed");
    throw error;
  }
  if (!review.ready) throw new LedgerError("Please answer the remaining questions and review again. Nothing was saved.", "rejected");
  return commitEntry({
    uid: input.uid, businessId: input.businessId, requestId: input.requestId,
    text: input.text, actions: toLedgerActions(review), channel: "web",
  });
}

export async function undoEntries(input: {
  uid: string; businessId: string; requestId: string; transactionIds: string[];
}): Promise<ReverseResult> {
  return reverseEntry({ ...input, reason: "user_undo" });
}

export type { CommitResult as EntrySaveResult, ReverseResult as EntryUndoResult };
