"use client";

import { useEffect, useMemo, useState } from "react";
import type { User } from "firebase/auth";
import { AppShell } from "@/components/app-shell";
import { TransactionComposer } from "@/components/transactions/transaction-composer";
import DashboardPage from "@/app/(app)/dashboard/page";
import TransactionsPage from "@/app/(app)/transactions/page";
import DebtsPage from "@/app/(app)/debts/page";
import InventoryPage from "@/app/(app)/inventory/page";
import ProfilePage from "@/app/(app)/profile/page";
import SubscriptionPage from "@/app/(app)/subscription/page";
import ReferralsPage from "@/app/(app)/referrals/page";
import TimelinePage from "@/app/(app)/timeline/page";
import NotificationsPage from "@/app/(app)/notifications/page";
import BooksPage from "@/app/(app)/books/page";
import { balanceSheet, cashFlow, periodFor, productProfit, profitAndLoss, taxSummary, type PeriodKey } from "@/lib/accounting/reports";

const PAGES: Record<string, () => React.ReactNode> = {
  quick: () => <TransactionComposer />,
  dashboard: () => <DashboardPage />, records: () => <TransactionsPage />, debts: () => <DebtsPage />,
  inventory: () => <InventoryPage />, profile: () => <ProfilePage />, subscription: () => <SubscriptionPage />,
  referrals: () => <ReferralsPage />, books: () => <BooksPage />, timeline: () => <TimelinePage />, notifications: () => <NotificationsPage />,
};
import { AuthContext } from "@/providers/auth-provider";
import { useAppStore } from "@/stores/app-store";
import { reviewPlan } from "@/lib/transactions/entry-plan";
import type { Business, Debt, InventoryItem, Transaction } from "@/types/domain";

const now = new Date();
const iso = (minsAgo: number) => new Date(now.getTime() - minsAgo * 60_000).toISOString();
const business: Business = { id: "shop", ownerId: "u", ownerName: "Ama Mensah", name: "Ama Provisions, Kejetia", category: "provision", location: "Kumasi", preferredLanguage: "english", createdAt: iso(9999), updatedAt: iso(9999) };
const t = (id: string, p: Partial<Transaction>): Transaction => ({ id, businessId: "shop", userId: "u", type: "sale", amount: 0, quantity: null, productName: null, customerName: null, customerNameNormalized: null, category: "General", paymentMethod: "cash", currency: "GHS, Cedis", notes: "", rawText: "", confidence: 1, createdAt: iso(30), syncStatus: "synced", source: "manual", ...p });
const transactions: Transaction[] = [
  t("0", { type: "investment", amount: 2000, rawText: "I had 2000 cedis in my drawer", createdAt: iso(3000), entryId: "e0" }),
  t("0b", { type: "stock_purchase", amount: 400, quantity: 100, unit: "pieces", productName: "soap", rawText: "bought 100 soap for 400 cedis", createdAt: iso(2900), entryId: "e0b", effects: { inventoryItemId: "s" } }),
  t("0c", { type: "credit_purchase", amount: 1500, quantity: 5, unit: "bags", productName: "rice (bags)", customerName: "Kofi Supplies", rawText: "5 bags rice on credit from Kofi for 1500", createdAt: iso(2000), entryId: "e0c", effects: { inventoryItemId: "r" } }),
  t("1", { type: "sale", amount: 170, quantity: 34, unit: "pieces", productName: "soap", rawText: "sold 34 soap", createdAt: iso(5), entryId: "e", cogs: 136, paymentMethod: "momo" }),
  t("2", { type: "stock_purchase", amount: 0, quantity: 234, unit: "bags", productName: "gari (bags)", rawText: "received 234 bags gari", createdAt: iso(6), entryId: "e" }),
  t("3", { type: "expense", amount: 45, productName: null, rawText: "paid trotro 45 cedis", notes: "Transport to Kejetia", createdAt: iso(90) }),
  t("4", { type: "debt", amount: 50, customerName: "Kofi Boateng", productName: "sugar", rawText: "Kofi owes me 50 for sugar", createdAt: iso(200) }),
  t("5", { type: "borrow_out", amount: 14, customerName: "Stephen", rawText: "I loan 14 cedis to Stephen", createdAt: iso(400) }),
];
const debts: Debt[] = [{ id: "d", businessId: "shop", customerName: "kofi boateng", originalAmount: 50, outstandingAmount: 50, repaymentHistory: [], status: "open", currency: "GHS, Cedis", createdAt: iso(200), lastActivityAt: iso(200), syncStatus: "synced" }];
const inventory: InventoryItem[] = [
  { id: "s", businessId: "shop", productName: "soap", unit: "pieces", quantity: 66, costedQuantity: 66, costedValue: 264, sellingPrice: 5, lowStockThreshold: 5, currency: "GHS, Cedis", createdAt: iso(999), updatedAt: iso(5), syncStatus: "synced" },
  { id: "r", businessId: "shop", productName: "rice (bags)", unit: "bags", quantity: 5, costedQuantity: 5, costedValue: 1500, sellingPrice: null, lowStockThreshold: 5, currency: "GHS, Cedis", createdAt: iso(999), updatedAt: iso(5), syncStatus: "synced" },
  { id: "g", businessId: "shop", productName: "gari (bags)", unit: "bags", quantity: 234, costedQuantity: 0, costedValue: 0, sellingPrice: null, lowStockThreshold: 10, currency: "GHS, Cedis", createdAt: iso(999), updatedAt: iso(5), syncStatus: "synced" },
];

const MESSAGE = "I received 234 gari today, add 45 oil to the inventory then sold 34 soap";
const act = (a: Record<string, unknown>) => ({ type: "sale", clauses: [0], quantity: null, unit: null, productName: null, unitPrice: null, amount: null, currency: null, customerName: null, paymentMethod: "unknown", adjustment: null, costSkipped: false, ...a });
const firstPlan = { kind: "record", query: null, command: null, reply: null,
  clauses: ["I received 234 gari today", "add 45 oil to the inventory", "sold 34 soap"].map((text) => ({ text, role: "action" })),
  actions: [act({ type: "stock_purchase", clauses: [0], quantity: 234, productName: "gari" }), act({ type: "stock_purchase", clauses: [1], quantity: 45, productName: "oil" }), act({ clauses: [2], quantity: 34, unit: "pieces", productName: "soap" })],
  questions: [] };
const answered = (text: string) => ({ ...firstPlan,
  clauses: [...firstPlan.clauses, ...text.split("\n").slice(1).map((l) => ({ text: l, role: "detail" }))],
  actions: [act({ type: "stock_purchase", clauses: [0, 3], quantity: 234, unit: "bags", productName: "gari" }), act({ type: "stock_purchase", clauses: [1, 4], quantity: 45, unit: "litres", productName: "oil" }), act({ clauses: [2, 5], quantity: 34, unit: "pieces", productName: "soap", amount: 170 })] });

function useFakeServer(mode: string) {
  useEffect(() => {
    const original = window.fetch;
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("/api/transactions/entry")) {
        const body = JSON.parse(String(init?.body ?? "{}"));
        await new Promise((r) => setTimeout(r, 300));
        if (mode === "outage") return new Response(JSON.stringify({ error: "ZURIA couldn't read that just now. Please try again. Your message is kept and nothing was saved." }), { status: 503 });
        if (body.mode === "record") {
          const plan = body.text.includes("\n") ? { ...firstPlan,
            clauses: [...firstPlan.clauses, { text: body.text.split("\n").slice(1).join("\n"), role: "detail" }],
            actions: [firstPlan.actions[0], firstPlan.actions[1], act({ clauses: [2, 3], quantity: 34, productName: "soap", amount: 170 })],
          } : firstPlan;
          const context = { products: inventory.map((item) => ({ name: item.productName!, unit: item.unit ?? null, sellingPrice: mode === "question" ? null : item.sellingPrice ?? null })), people: [] };
          const review = reviewPlan(body.text, plan as never, { quick: true, context });
          if (!review.ready) return new Response(JSON.stringify({ saved: false, plan, review }));
          return new Response(JSON.stringify({ saved: true, transactions: review.actions.map((a, i) => t(`sample-${i}`, {
            type: a.type, quantity: a.quantity, unit: a.unit, productName: a.inventoryName, amount: a.amount ?? 0, rawText: a.sourceText,
          })), inventory: [], debts: [], loans: [], suppliers: [], untrackedProducts: [], replayed: false, entryId: "sample" }));
        }
        if (body.mode === "review") {
          const plan = body.text.includes("\n") ? answered(body.text) : firstPlan;
          return new Response(JSON.stringify({ plan, review: reviewPlan(body.text, plan as never), notes: [] }));
        }
        if (body.mode === "save") {
          const saved = [t("n1", { type: "stock_purchase", quantity: 234, unit: "bags", productName: "gari (bags)" }), t("n2", { type: "stock_purchase", quantity: 45, unit: "litres", productName: "oil (litres)" }), t("n3", { amount: 170, quantity: 34, unit: "pieces", productName: "soap" })];
          return new Response(JSON.stringify({ transactions: saved, inventory: [], debts: [], loans: [], untrackedProducts: [], replayed: false, entryId: "x" }));
        }
        return new Response(JSON.stringify({ transactions: [], inventory: [], debts: [], loans: [] }));
      }
      if (String(input).includes("/api/intelligence/timeline")) return new Response("[]");
      if (String(input).includes("/api/books")) {
        const q = new URL(String(input), window.location.origin).searchParams;
        const period = periodFor((q.get("period") ?? "month") as PeriodKey);
        const report = q.get("report");
        const data = report === "pnl" ? profitAndLoss(transactions, period) : report === "balance_sheet" ? balanceSheet(transactions, period.to)
          : report === "cash_flow" ? cashFlow(transactions, period) : report === "product_profit" ? productProfit(transactions, period)
          : { ...taxSummary(transactions, period), settings: null };
        await new Promise((r) => setTimeout(r, 200));
        return new Response(JSON.stringify({ data, usage: { allowed: true, limit: 15, period: "daily", used: 3 } }));
      }
      if (String(input).includes("/api/share")) return new Response(JSON.stringify({ url: "https://zuria.vercel.app/share/preview-token" }));
      return original(input, init);
    };
    return () => { window.fetch = original; };
  }, [mode]);
}

export function Preview() {
  const [params, setParams] = useState<URLSearchParams | null>(null);
  useEffect(() => setParams(new URLSearchParams(window.location.search)), []);
  const page = params?.get("page") ?? "dashboard";
  const mode = params?.get("mode") ?? "normal";
  useFakeServer(mode);
  const fakeUser = useMemo(() => ({ getIdToken: async () => "preview" }) as unknown as User, []);

  useEffect(() => {
    const seed = () => {
      const s = useAppStore.getState();
      s.setBusiness(business);
      s.setUser({ id: "u", phoneNumber: "+233241234567", ownerName: "Ama Mensah", businessId: "shop", onboardingComplete: true, preferredLanguage: "english", createdAt: iso(9999), updatedAt: iso(9999), subscriptionPlan: "free" });
      if (mode !== "empty") { s.setTransactions(transactions); s.setDebts(debts); s.setInventory(inventory); }
      s.setSuppliers(mode === "empty" ? [] : [{ id: "k", businessId: "shop", supplierName: "Kofi Supplies", originalAmount: 1500, outstandingAmount: 1000, paymentHistory: [], status: "open", currency: "GHS, Cedis", createdAt: iso(2000), lastActivityAt: iso(100), syncStatus: "synced" }]);
      s.setLoans(mode === "empty" ? [] : [{ id: "l", businessId: "shop", direction: "given", counterpartyName: "Stephen", originalAmount: 14, outstandingAmount: 14, repaymentHistory: [], status: "open", currency: "GHS, Cedis", notes: "", createdAt: iso(400), lastActivityAt: iso(400), syncStatus: "synced" }]);
      s.setLoading(false);
    };
    seed();
    // The data hook tries to load from Firestore (not configured here); seed again after it settles.
    const timer = setTimeout(seed, 600);
    return () => clearTimeout(timer);
  }, [mode]);

  if (!params) return null;
  return (
    <AuthContext.Provider value={{ firebaseUser: fakeUser, initializing: false, firebaseReady: true, sessionError: false }}>
      <AppShell>{(PAGES[page] ?? PAGES.dashboard)()}</AppShell>
      <script dangerouslySetInnerHTML={{ __html: `window.__ZURIA_PREVIEW_MESSAGE=${JSON.stringify(MESSAGE)}` }} />
    </AuthContext.Provider>
  );
}
