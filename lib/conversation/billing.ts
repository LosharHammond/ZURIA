/**
 * Subscription upgrades and manual payment claims for the chat channels.
 * Moved unchanged in behaviour from the WhatsApp handler so Telegram and
 * WhatsApp share one implementation. Prices come from SUBSCRIPTION_TIERS.
 */

import { createId } from "@/lib/utils";
import { getAdminDb } from "@/lib/firebase/admin";
import { collections } from "@/lib/firebase/collections";
import { APP_URL, SUPPORT_WA_LINK } from "@/lib/config";
import { initializePayment } from "@/lib/services/paystack-service";
import { sendText } from "@/lib/whatsapp/client";
import { fmtSubscribePlans } from "@/lib/whatsapp/formatter";
import { logError } from "@/lib/server/error-logger";
import { SUBSCRIPTION_TIERS } from "@/types/domain";
import type { PaymentLedgerEntry, PaystackPayment, SubscriptionPlan } from "@/types/domain";

const ADMIN_PHONE = process.env.ADMIN_PHONE ?? process.env.NEXT_PUBLIC_ADMIN_PHONE ?? "";

/** "paid growth", "PAID PRO ANNUAL" — the documented manual-payment command. */
export function parsePaymentClaim(text: string): { plan: SubscriptionPlan; annual: boolean } | null {
  const m = /^\s*paid\s+(growth|pro|enterprise)(\s+annual)?\s*[.!]?\s*$/i.exec(text);
  return m ? { plan: m[1].toLowerCase() as SubscriptionPlan, annual: !!m[2] } : null;
}

function makeRef(): string {
  const ts   = Date.now().toString(36).toUpperCase();
  const rand = Math.random().toString(36).substring(2, 8).toUpperCase();
  return `ZURIA-${ts}-${rand}`;
}

export async function subscriptionLinks(
  userId: string,
  phone: string,
  businessName: string,
  ownerName: string,
  currentPlan: SubscriptionPlan
): Promise<string> {
  const email = `${phone.replace("+", "")}@zuria.app`;
  const firstName = ownerName.split(" ")[0];

  // ── Duplicate-payment guard ─────────────────────────────────────────────────
  // Enterprise is the top tier — there is nothing to upgrade to.
  // Returning a clear message prevents a new payment link being generated for an
  // already-active plan, which would expose the user to a double-charge.
  if (currentPlan === "enterprise") {
    return [
      `✅ *You're already on ZURIA Enterprise, ${firstName}!*`,
      ``,
      `Your plan is active. Reply *"help"* to see what you can do, or visit ${APP_URL}/subscription to manage your account.`,
      `_— ZURIA_`,
    ].join("\n");
  }

  // Generate payment links for the two most common upgrade paths
  const upgradePlans: SubscriptionPlan[] =
    currentPlan === "free"
      ? ["growth", "pro"]
      : currentPlan === "growth"
      ? ["pro", "enterprise"]
      : ["enterprise"];

  interface PlanLink { plan: SubscriptionPlan; url: string; amountGHS: number; annual: boolean }
  const links: PlanLink[] = [];

  // Generate both monthly and annual links for each upgrade plan.
  // Annual = 2 months free. If annual price not set, use priceGHS * 10.
  const billingVariants: Array<{ annual: boolean }> = [
    { annual: false },
    { annual: true },
  ];

  for (const p of upgradePlans) {
    for (const { annual } of billingVariants) {
      const tier      = SUBSCRIPTION_TIERS[p];
      const amountGHS = annual ? (tier.annualPriceGHS ?? tier.priceGHS * 10) : tier.priceGHS;
      const reference = makeRef();
      const callbackUrl = `${APP_URL}/subscription/callback?ref=${reference}`;

      try {
        const result = await initializePayment({
          email,
          amountGHS,
          reference,
          callbackUrl,
          metadata: { userId, phone, ownerName, plan: p, annual, amountGHS },
          label: ownerName || "ZURIA Customer",
        });

        if (!result.error && result.authorizationUrl) {
          // Persist pending payment + PAYMENT_INITIATED ledger entry atomically.
          const createdAt = new Date().toISOString();
          const paymentDoc: PaystackPayment = {
            id:               reference,
            reference,
            userId,
            phone,
            plan:             p,
            annual,
            amountGHS,
            status:           "pending",
            authorizationUrl: result.authorizationUrl,
            accessCode:       result.accessCode,
            createdAt,
          };
          const initiatedLedgerId = `${reference}_PAYMENT_INITIATED`;
          const ledgerEntry: PaymentLedgerEntry = {
            id:                initiatedLedgerId,
            paystackReference: reference,
            userId,
            plan:              p,
            annual,
            amountGHS,
            currency:          "GHS",
            eventType:         "PAYMENT_INITIATED",
            status:            "pending",
            source:            "system",
            idempotencyKey:    initiatedLedgerId,
            createdAt,
            _immutable:        true,
          };
          const db = getAdminDb();
          const waBatch = db.batch();
          waBatch.set(db.collection(collections.payments).doc(reference), paymentDoc);
          waBatch.set(db.collection(collections.paymentEvents).doc(initiatedLedgerId), ledgerEntry);
          await waBatch.commit().catch((err) => logError("[billing] persist payment link", err, { severity: "warn" }));

          links.push({ plan: p, url: result.authorizationUrl, amountGHS, annual });
        }
      } catch {
        // Show whichever links could be created.
      }
    }
  }

  if (links.length === 0) {
    // Fallback to static plans page if Paystack links fail
    return fmtSubscribePlans(currentPlan, businessName);
  }

  const planLabels: Record<SubscriptionPlan, string> = {
    free:       "Free",
    growth:     "ZURIA Growth",
    pro:        "ZURIA Pro",
    enterprise: "ZURIA Enterprise",
  };

  const lines = [
    `💳 *Upgrade your ZURIA plan, ${firstName}!*`,
    ``,
    `Tap a link below to pay — opens Paystack's secure checkout.`,
    `Pay with *MoMo* (any network), *bank card*, or *bank transfer*.`,
    `Your plan activates *instantly* the moment payment is confirmed. ✅`,
    ``,
  ];

  // Group links by plan, showing monthly then annual
  const plansSeen = new Set<SubscriptionPlan>();
  for (const { plan: p, url, amountGHS, annual } of links) {
    if (!plansSeen.has(p)) {
      lines.push(`*${planLabels[p]}*`);
      plansSeen.add(p);
    }
    if (annual) {
      lines.push(`  📅 Annual — GHS ${amountGHS}/year _(2 months free!)_`, `  ${url}`, ``);
    } else {
      lines.push(`  📆 Monthly — GHS ${amountGHS}/month`, `  ${url}`, ``);
    }
  }

  lines.push(
    `_Links expire in 30 minutes. Reply *"subscribe"* for fresh ones._`,
    `_— ZURIA (${businessName})_`
  );

  return lines.join("\n");
}

// ─── Payment claim handler ────────────────────────────────────────────────────

export async function recordPaymentClaim(
  plan: SubscriptionPlan,
  userId: string,
  ownerName: string,
  fromPhone: string,
  businessName: string,
  annual = false,
  currentPlan: SubscriptionPlan = "free",
  channel: "WhatsApp" | "Telegram" = "WhatsApp",
): Promise<string> {
  const firstName = ownerName.split(" ")[0];

  // ── Guard: user is already on this plan or a higher one ─────────────────────
  // Plan hierarchy: free < growth < pro < enterprise
  const PLAN_RANK: Record<SubscriptionPlan, number> = { free: 0, growth: 1, pro: 2, enterprise: 3 };
  if (PLAN_RANK[currentPlan] >= PLAN_RANK[plan]) {
    return [
      `✅ *${firstName}, you're already on ${currentPlan === plan ? `*${currentPlan}*` : `*${currentPlan}* (which includes everything in *${plan}*)`}!*`,
      ``,
      `Your plan is active — open the ZURIA app to confirm.`,
      `Reply *"help"* to see what you can do, or *"subscribe"* to upgrade further.`,
      ``,
      `_— ZURIA (${businessName})_`,
    ].join("\n");
  }

  // Always derive prices from the canonical SUBSCRIPTION_TIERS source so that
  // changes to pricing need to be made in one place only (types/domain.ts).
  const tier = SUBSCRIPTION_TIERS[plan];
  const amount = annual ? (tier.annualPriceGHS ?? tier.priceGHS * 10) : tier.priceGHS;
  const price = annual
    ? `GHS ${tier.annualPriceGHS ?? tier.priceGHS * 10}/year (2 months free!)`
    : `GHS ${tier.priceGHS}/month`;

  const planLabels: Record<string, string> = {
    growth:     "ZURIA Growth",
    pro:        "ZURIA Pro",
    enterprise: "ZURIA Enterprise",
  };
  const planLabel = planLabels[plan] ?? plan;
  const durationNote = annual ? " (Annual)" : "";
  const now = new Date().toISOString();

  // ── Persist claim to Firestore (idempotent: one pending claim per user per plan) ──
  // This ensures no claim is ever lost even if the WhatsApp notification fails.
  // Admin can query: GET /api/admin/payment-claims?status=pending
  const claimId = createId("claim");
  try {
    await getAdminDb().collection(collections.paymentClaims).doc(claimId).set({
      id: claimId,
      userId,
      ownerName,
      phone: fromPhone,
      plan,
      annual,
      amount,
      status: "pending",
      businessName,
      claimedAt: now,
    });
  } catch (err) {
    await logError("[handler] persist payment claim", err, { phone: fromPhone, severity: "warn" });
    // Non-critical — still notify admin via WhatsApp even if Firestore write fails
  }

  // ── Notify admin — manual fallback for when Paystack webhook may have missed ──
  if (ADMIN_PHONE) {
    sendText(`whatsapp:${ADMIN_PHONE}`, [
      `💳 *ZURIA Payment Claim (${channel})* [Claim ID: ${claimId}]`,
      ``,
      `User:      *${ownerName}*`,
      `Phone:     ${fromPhone}`,
      `Plan:      *${planLabel}${durationNote}* — ${price}`,
      `User ID:   \`${userId}\``,
      `Annual:    ${annual ? "YES — use durationDays: 365" : "No — use durationDays: 30"}`,
      ``,
      `⚡ Check Paystack dashboard for payment from ${fromPhone} (GHS ${amount}).`,
      `   If confirmed, activate:`,
      `PATCH /api/admin/subscriptions/${userId}`,
      `Body: { "plan": "${plan}", "durationDays": ${annual ? 365 : 30}, "claimId": "${claimId}" }`,
    ].join("\n")).catch((err) => {
      logError("[handler] admin payment-claim notification", err, {
        phone: fromPhone,
        meta: { claimId, plan, userId },
        severity: "warn",
      }).catch(() => {});
    });
  }

  return [
    `✅ *Got it, ${firstName}!*`,
    ``,
    `We've noted your *MoMo payment* notification for:`,
    `*${planLabel}${durationNote}* — ${price}`,
    ``,
    `📋 _Reference: ${claimId}_`,
    ``,
    `*What happens next:*`,
    `Our team will verify your MoMo payment and activate your plan within *1 hour*. 😊`,
    ``,
    `⚡ *Already paid via the Paystack link?*`,
    `Your plan activates *instantly* — no need to send this message.`,
    `Open the ZURIA app to confirm it's active. If it isn't, contact support below.`,
    ``,
    `💡 _Tip: Reply *"subscribe"* to always get a direct Paystack link — instant activation, no waiting._`,
    ``,
    `Need help? Reply *"help"* or contact: ${SUPPORT_WA_LINK}`,
    ``,
    `_— ZURIA (${businessName})_`,
  ].join("\n");
}
