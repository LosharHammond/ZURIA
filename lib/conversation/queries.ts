/**
 * Reports for the chat channels. Every figure comes from stored records via
 * deterministic formatters; the language model never writes a balance.
 */

import { getAdminDb } from "@/lib/firebase/admin";
import { collections } from "@/lib/firebase/collections";
import { APP_URL } from "@/lib/config";
import {
  fmtDebts, fmtEndOfDayReport, fmtFullDashboard, fmtLoans, fmtMonthlyReport,
  fmtReferralStatus, fmtWeeklyReport,
} from "@/lib/whatsapp/formatter";
import {
  getAllTransactions, getLoans, getMonthTransactions, getOpenDebts,
  getTodayAndYesterdayTransactions, getWeekTransactions,
} from "@/lib/whatsapp/session";
import type { AppUser, Business, BusinessCategory, Debt, SubscriptionPlan } from "@/types/domain";
import type { QueryKind } from "@/lib/transactions/entry-plan";
import { loadBooks } from "@/lib/accounting/data";
import { fmtAccounts, fmtBalanceSheet, fmtProfit, fmtStockValue, fmtSuppliers } from "./books-format";

export function summariseDebts(debts: Debt[]) {
  const DAY_MS = 86_400_000;
  const now = Date.now();
  const open = debts.filter((d) => d.outstandingAmount > 0);
  let overdue7 = 0, overdue30 = 0;
  for (const d of open) {
    if (!d.createdAt) continue;
    const age = Math.floor((now - new Date(d.createdAt).getTime()) / DAY_MS);
    if (age >= 30) overdue30++;
    else if (age >= 7) overdue7++;
  }
  return { openCount: open.length, openTotal: open.reduce((s, d) => s + d.outstandingAmount, 0), overdue7, overdue30 };
}

export function gateMessage(feature: string, planName: string, businessName: string): string {
  return [
    `🔒 *${feature.charAt(0).toUpperCase() + feature.slice(1)} is a ${planName} feature.*`,
    "",
    `You're on the Free plan, ${businessName}.`,
    `Upgrade to *${planName}* to unlock ${feature} and detailed analytics.`,
    "",
    "Type *subscribe* to see upgrade options.",
  ].join("\n");
}

export interface QueryContext {
  user: AppUser;
  business: Business;
  plan: SubscriptionPlan;
}

export async function runQuery(kind: QueryKind, ctx: QueryContext): Promise<string> {
  const { user, business, plan } = ctx;
  const businessId = business.id;
  const ownerName = user.ownerName ?? "there";
  const businessName = business.name ?? "Your Business";
  const category: BusinessCategory = business.category ?? "provision";
  const referralLink = user.referralCode ? `${APP_URL}/?ref=${user.referralCode}` : undefined;
  const referralBalance = user.referralBalance ?? 0;
  const thisMonth = new Date().toISOString().slice(0, 7);
  const monthlyReferrals = (user.referralMonthlyResetKey ?? "") === thisMonth ? (user.referralMonthlyCount ?? 0) : 0;
  const canMonthly = plan === "growth" || plan === "pro" || plan === "enterprise";
  const canFull = plan === "pro" || plan === "enterprise";

  switch (kind) {
    case "full_dashboard": {
      if (!canFull) return gateMessage("full dashboard", "ZURIA Pro", businessName);
      const txns = await getAllTransactions(businessId, 2000);
      return fmtFullDashboard(txns, ownerName, category, businessName, plan);
    }
    case "monthly_report": {
      if (!canMonthly) return gateMessage("monthly report", "ZURIA Growth", businessName);
      const [txns, debts] = await Promise.all([getMonthTransactions(businessId), getOpenDebts(businessId)]);
      const d = summariseDebts(debts);
      return fmtMonthlyReport(txns, ownerName, category, businessName, referralLink, referralBalance, monthlyReferrals, d.openCount, d.openTotal, d.overdue7, d.overdue30);
    }
    case "weekly_report": {
      const [txns, debts] = await Promise.all([getWeekTransactions(businessId), getOpenDebts(businessId)]);
      const d = summariseDebts(debts);
      return fmtWeeklyReport(txns, ownerName, category, businessName, referralLink, referralBalance, monthlyReferrals, d.openCount, d.openTotal, d.overdue7, d.overdue30);
    }
    case "summary": {
      const [txns, debts] = await Promise.all([getTodayAndYesterdayTransactions(businessId), getOpenDebts(businessId)]);
      const d = summariseDebts(debts);
      return fmtEndOfDayReport(txns, ownerName, category, businessName, referralLink, referralBalance, monthlyReferrals, d.openCount, d.openTotal);
    }
    case "debts":
      return fmtDebts(await getOpenDebts(businessId), businessName);
    case "loans":
      return fmtLoans(await getLoans(businessId), businessName);
    case "stock":
      return fmtStockValue(await loadBooks(business));
    case "profit":
      return fmtProfit(await loadBooks(business));
    case "balance_sheet":
      return fmtBalanceSheet(await loadBooks(business));
    case "accounts":
      return fmtAccounts(await loadBooks(business));
    case "suppliers":
      return fmtSuppliers(await loadBooks(business));
    case "referral": {
      const pending = await getAdminDb().collection(collections.withdrawals)
        .where("userId", "==", user.id)
        .where("status", "in", ["pending", "processing"])
        .limit(1)
        .get();
      return fmtReferralStatus(ownerName, businessName, user.referralCode ?? "", referralBalance, user.referralCount ?? 0, monthlyReferrals, referralLink, !pending.empty);
    }
  }
}
