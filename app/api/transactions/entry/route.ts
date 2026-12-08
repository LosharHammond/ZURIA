/**
 * POST /api/transactions/entry — the website's record flow.
 *
 *   mode "record": interprets with trusted shop facts and commits a clear
 *                  entry immediately. Returns a question only if needed.
 *   mode "review": Groq interprets the draft; deterministic review returns
 *                  actions and any questions. Never writes ledger records.
 *   mode "save":   re-reviews the proposal and commits it atomically with an
 *                  idempotency key (requestId) — retries apply once.
 *   mode "undo":   reverses saved transactions atomically (records kept).
 *
 * Every mode requires a Firebase ID token whose uid is the business's
 * `ownerId` (see types/domain.ts and the register route).
 */

import { NextResponse } from "next/server";
import { z } from "zod";
import { verifyIdToken, getAdminDb } from "@/lib/firebase/admin";
import { collections } from "@/lib/firebase/collections";
import { rateLimit } from "@/lib/rate-limit";
import { LedgerError } from "@/lib/ledger/core";
import { previewEntry, commitEntry, replayCommittedEntry } from "@/lib/ledger/firestore";
import { loadEntryContext } from "@/lib/transactions/load-context";
import { planSchema, toLedgerActions, MAX_ENTRY_TEXT, MAX_ENTRY_DRAFT, MAX_ENTRY_ACTIONS } from "@/lib/transactions/entry-plan";
import { interpretMessage } from "@/lib/transactions/interpret-entry";
import { saveReviewedEntry, undoEntries } from "@/lib/transactions/save-entry";
import { createLogger } from "@/lib/observability/logger";
import type { Business } from "@/types/domain";

const logger = createLogger("api:transactions-entry");

const businessId = z.string().min(1).max(120).regex(/^[^/]+$/);
const draft = z.string().trim().min(1).max(MAX_ENTRY_DRAFT).refine((t) => t.split("\n").every((line) => line.length <= MAX_ENTRY_TEXT), `Each line must be ${MAX_ENTRY_TEXT} characters or fewer`);
const requestSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("record"), businessId, text: draft, requestId: z.string().uuid(), questions: z.array(z.string().max(240)).max(MAX_ENTRY_ACTIONS).optional() }),
  z.object({ mode: z.literal("review"), businessId, text: draft, questions: z.array(z.string().max(240)).max(MAX_ENTRY_ACTIONS).optional() }),
  z.object({ mode: z.literal("save"), businessId, text: draft, requestId: z.string().uuid(), plan: planSchema }),
  z.object({ mode: z.literal("undo"), businessId, requestId: z.string().uuid(), transactionIds: z.array(z.string().min(1).max(200)).min(1).max(20) }),
]);

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(req: Request) {
  const decoded = await verifyIdToken(req.headers.get("Authorization"));
  if (!decoded) return json({ error: "Please sign in again." }, 401);
  if (!rateLimit(`entry:${decoded.uid}`, 30, 60_000).allowed) return json({ error: "Please wait a moment before trying again. Nothing was saved." }, 429);

  let body: z.infer<typeof requestSchema>;
  try {
    const raw = await req.text();
    if (raw.length > 40_000) throw new Error("Too large");
    body = requestSchema.parse(JSON.parse(raw));
  } catch {
    return json({ error: "Please check your entry and review it again." }, 400);
  }

  try {
    const business = await getAdminDb().collection(collections.businesses).doc(body.businessId).get();
    if (!business.exists || (business.data() as Partial<Business>).ownerId !== decoded.uid) {
      return json({ error: "This business is not available for your account." }, 403);
    }

    if (body.mode === "record") {
      const identity = { uid: decoded.uid, businessId: body.businessId, requestId: body.requestId, text: body.text };
      const replay = await replayCommittedEntry(identity);
      if (replay) return json({ saved: true, ...replay });
      const context = await loadEntryContext(body.businessId);
      const result = await interpretMessage({ text: body.text, pendingQuestions: body.questions, userId: decoded.uid, quick: true, context });
      if (!result.ok) return json({ error: result.message, reason: result.reason }, 503);
      if (!result.review) return json({ saved: false, plan: result.plan, review: null, message: "Tell me what you sold, bought, spent or received. For reports, open Books." });
      if (!result.review.ready) return json({ saved: false, plan: result.plan, review: result.review, notes: [] });
      const saved = await commitEntry({ ...identity, actions: toLedgerActions(result.review), channel: "web" });
      return json({ saved: true, ...saved });
    }

    if (body.mode === "review") {
      const result = await interpretMessage({ text: body.text, pendingQuestions: body.questions, userId: decoded.uid });
      if (!result.ok) return json({ error: result.message, reason: result.reason }, 503);
      if (!result.review) {
        return json({
          plan: result.plan, review: null,
          message: "This box records sales, stock, expenses, debts and loans. For reports, open Reports or Records.",
        });
      }
      const review = result.review;
      let notes: string[] = [];
      if (review.ready) {
        const check = await previewEntry({ uid: decoded.uid, businessId: body.businessId, actions: toLedgerActions(review), channel: "web" });
        if (!check.ok) {
          review.ready = false;
          review.questions = [...review.questions, { action: null, field: "stock", text: check.message }];
        } else if (check.untrackedProducts.length) {
          notes = [`Stock isn't tracked for ${check.untrackedProducts.join(", ")}, so it won't change.`];
        }
      }
      return json({ plan: result.plan, review, notes });
    }

    if (body.mode === "save") {
      const result = await saveReviewedEntry({ uid: decoded.uid, businessId: body.businessId, requestId: body.requestId, text: body.text, plan: body.plan });
      return json(result);
    }

    const result = await undoEntries({ uid: decoded.uid, businessId: body.businessId, requestId: body.requestId, transactionIds: body.transactionIds });
    return json(result);
  } catch (error) {
    if (error instanceof LedgerError) {
      const status = error.code === "not_owner" ? 403 : error.code === "not_found" ? 404 : 409;
      return json({ error: error.message, code: error.code }, status);
    }
    logger.error("entry request failed", { mode: body.mode, err: error instanceof Error ? error.name : "unknown" });
    if (body.mode === "review") return json({ error: "Couldn't review that entry. Please try again. Nothing was saved." }, 503);
    if (body.mode === "record") return json({ error: "I couldn't confirm that send. Send it again to check safely — it won't be added twice." }, 503);
    if (body.mode === "save") return json({ error: "Couldn't confirm the save. Press save again to check safely — it won't be saved twice." }, 503);
    return json({ error: "Couldn't confirm the undo. Try again — it won't be undone twice." }, 503);
  }
}
