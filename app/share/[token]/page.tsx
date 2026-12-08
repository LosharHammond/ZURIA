import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getAdminDb } from "@/lib/firebase/admin";
import { collections } from "@/lib/firebase/collections";
import { readShareToken } from "@/lib/server/share-token";
import { statementFor } from "@/lib/accounting/reports";
import { formatMoney } from "@/lib/utils";
import { toIso as iso } from "@/lib/to-iso";
import type { Business, Transaction } from "@/types/domain";
import { PrintButton } from "./print-button";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "ZURIA", robots: { index: false, follow: false } };

const day = (s: string) => new Date(s).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const title = (s: string) => s.replace(/\b\w/g, (c) => c.toUpperCase());

/** A receipt or statement a business shared through a signed link. */
export default async function SharedDocument({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const payload = readShareToken(token);
  if (!payload) notFound();
  const db = getAdminDb();
  const bizSnap = await db.collection(collections.businesses).doc(payload.b).get();
  if (!bizSnap.exists) notFound();
  const business = bizSnap.data() as Business;

  const header = (
    <header className="border-b pb-4">
      <p className="font-display text-2xl font-bold">{business.name}</p>
      <p className="text-sm text-muted-foreground">{[business.location, business.phone].filter(Boolean).join(" · ")}</p>
      {business.taxId && <p className="text-sm text-muted-foreground">Tax ID: {business.taxId}</p>}
    </header>
  );

  if (payload.k === "receipt") {
    const snap = await db.collection(collections.transactions).doc(payload.t).get();
    const data = snap.data();
    if (!snap.exists || data?.businessId !== payload.b || data?.deleted) notFound();
    const t = { ...(data as Transaction), id: snap.id, createdAt: iso(data!.createdAt) };
    const kind = t.type === "repayment" ? "Payment receipt" : t.type === "debt" ? "Invoice (on credit)" : "Receipt";
    const net = t.amount - (t.taxAmount ?? 0);
    return (
      <main className="mx-auto max-w-md bg-card p-6 print:p-0">
        {header}
        <section className="py-4">
          <h1 className="font-display text-xl font-bold">{kind}</h1>
          <p className="text-sm text-muted-foreground">No. {snap.id.replace(/^entry_/, "").slice(0, 10).toUpperCase()} · {day(t.createdAt)}</p>
          {t.customerName && <p className="mt-2 text-sm">{t.type === "repayment" ? "Received from" : "To"}: <strong>{title(t.customerName)}</strong></p>}
          <table className="mt-4 w-full text-sm">
            <thead><tr className="border-b text-left"><th className="py-2 font-medium">Item</th><th className="py-2 text-right font-medium">Qty</th><th className="py-2 text-right font-medium">Amount</th></tr></thead>
            <tbody>
              <tr className="border-b">
                <td className="py-2">{t.productName ?? (t.type === "repayment" ? "Payment on account" : t.notes || "Goods and services")}</td>
                <td className="py-2 text-right tabular">{t.quantity ? `${t.quantity}${t.unit && t.unit !== "pieces" ? ` ${t.unit}` : ""}` : ""}</td>
                <td className="py-2 text-right tabular">{formatMoney(t.amount)}</td>
              </tr>
            </tbody>
          </table>
          {t.taxAmount ? (
            <dl className="mt-3 space-y-1 text-sm">
              <div className="flex justify-between"><dt>Before tax</dt><dd className="tabular">{formatMoney(net)}</dd></div>
              <div className="flex justify-between"><dt>{business.tax?.label ?? "Tax"}</dt><dd className="tabular">{formatMoney(t.taxAmount)}</dd></div>
            </dl>
          ) : null}
          <p className="mt-4 flex justify-between border-t pt-3 text-lg font-bold"><span>Total</span><span className="tabular">{formatMoney(t.amount)}</span></p>
          {t.type === "debt" && <p className="mt-2 text-sm text-muted-foreground">Not yet paid.</p>}
        </section>
        <footer className="flex items-center justify-between border-t pt-4 text-xs text-muted-foreground">
          <span>Recorded with ZURIA</span><PrintButton />
        </footer>
      </main>
    );
  }

  const txSnap = await db.collection(collections.transactions).where("businessId", "==", payload.b).limit(25_000).get();
  const txns = txSnap.docs.map((d) => ({ ...(d.data() as Transaction), id: d.id, createdAt: iso(d.data().createdAt) }));
  const s = statementFor(txns, payload.n, payload.p);
  return (
    <main className="mx-auto max-w-2xl bg-card p-6 print:p-0">
      {header}
      <section className="py-4">
        <h1 className="font-display text-xl font-bold">Statement for {title(payload.n)}</h1>
        <p className="text-sm text-muted-foreground">{payload.p === "customer" ? "Goods taken on credit and payments" : "Goods supplied on credit and payments"} · as of {day(new Date().toISOString())}</p>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[480px] text-sm">
            <thead><tr className="border-b text-left"><th className="py-2 font-medium">Date</th><th className="py-2 font-medium">Details</th><th className="py-2 text-right font-medium">Charged</th><th className="py-2 text-right font-medium">Paid</th><th className="py-2 text-right font-medium">Balance</th></tr></thead>
            <tbody>
              {s.lines.map((l, i) => (
                <tr key={i} className="border-b">
                  <td className="py-2">{day(l.date)}</td><td className="py-2">{l.description}</td>
                  <td className="py-2 text-right tabular">{l.charge ? formatMoney(l.charge) : ""}</td>
                  <td className="py-2 text-right tabular">{l.payment ? formatMoney(l.payment) : ""}</td>
                  <td className="py-2 text-right tabular">{formatMoney(l.balance)}</td>
                </tr>
              ))}
              {!s.lines.length && <tr><td colSpan={5} className="py-4 text-center text-muted-foreground">No entries.</td></tr>}
            </tbody>
          </table>
        </div>
        <p className="mt-4 flex justify-between border-t pt-3 text-lg font-bold"><span>{payload.p === "customer" ? "Amount due" : "Amount owed"}</span><span className="tabular">{formatMoney(s.balance)}</span></p>
      </section>
      <footer className="flex items-center justify-between border-t pt-4 text-xs text-muted-foreground">
        <span>Recorded with ZURIA</span><PrintButton />
      </footer>
    </main>
  );
}
