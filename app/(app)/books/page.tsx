"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { AlertTriangle, Download, Loader2, Printer } from "lucide-react";
import { useOwnerApi, ApiError } from "@/hooks/use-owner-api";
import { useAppStore } from "@/stores/app-store";
import { formatMoney, cn } from "@/lib/utils";
import type { BalanceSheet, CashFlow, ProfitAndLoss, TaxSummary } from "@/lib/accounting/reports";
import type { RetrievalResult } from "@/lib/billing/retrievals";

const PERIODS = [
  { key: "today", label: "Today" }, { key: "week", label: "This week" }, { key: "month", label: "This month" },
  { key: "last_month", label: "Last month" }, { key: "year", label: "This year" }, { key: "all", label: "All time" },
] as const;
const TABS = [
  { key: "pnl", label: "Profit" }, { key: "balance_sheet", label: "Owns & owes" }, { key: "cash_flow", label: "Money" },
  { key: "tax", label: "Tax" }, { key: "exports", label: "For your accountant" },
] as const;
type TabKey = (typeof TABS)[number]["key"];
type ProductRow = { product: string; quantity: number; sales: number; cost: number; profit: number; incomplete: boolean };

interface Loaded { data: unknown; usage: RetrievalResult; truncated?: boolean }

function Row({ label, amount, strong, indent, negative }: { label: string; amount: number; strong?: boolean; indent?: boolean; negative?: boolean }) {
  const shown = negative ? -Math.abs(amount) : amount;
  return (
    <div className={cn("flex items-baseline justify-between gap-4 py-2", strong && "border-t font-semibold", indent && "pl-4")}>
      <dt className="min-w-0">{label}</dt>
      <dd className={cn("shrink-0 tabular", strong && "font-display text-lg font-bold", shown < 0 && "text-money-out")}>
        {shown < 0 ? "−" : ""}{formatMoney(Math.abs(shown))}
      </dd>
    </div>
  );
}

export default function BooksPage() {
  const api = useOwnerApi();
  const business = useAppStore((s) => s.business);
  const [period, setPeriod] = useState<(typeof PERIODS)[number]["key"]>("month");
  const [tab, setTab] = useState<TabKey>("pnl");
  const [cache, setCache] = useState<Record<string, Loaded>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [usage, setUsage] = useState<RetrievalResult | null>(null);
  const key = `${tab}:${period}`;

  const load = useCallback(async () => {
    if (!api.ready || tab === "exports" || cache[key]) return;
    setBusy(true); setError(null);
    try {
      const res = await api.getJson<Loaded>("/api/books", { report: tab, period });
      setCache((c) => ({ ...c, [key]: res }));
      setUsage(res.usage);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Couldn't load this report.");
    } finally { setBusy(false); }
  }, [api, tab, period, key, cache]);

  useEffect(() => { load(); }, [load]);

  const current = cache[key];

  return (
    <div className="space-y-6">
      <header>
        <h1 className="font-display text-3xl font-bold">Books</h1>
        <p className="mt-1 text-sm text-muted-foreground">Profit, what you own and owe, and money in each account — worked out from your saved entries.</p>
      </header>

      <div className="-mx-4 overflow-x-auto px-4 print:hidden" role="group" aria-label="Period">
        <div className="flex w-max gap-2">
          {PERIODS.map((p) => (
            <button key={p.key} type="button" onClick={() => setPeriod(p.key)} aria-pressed={period === p.key}
              className={cn("h-11 rounded-lg border px-3 text-sm font-medium", period === p.key ? "border-primary bg-accent text-accent-foreground" : "bg-card text-muted-foreground")}>
              {p.label}
            </button>
          ))}
        </div>
      </div>

      <div className="-mx-4 overflow-x-auto border-b px-4 print:hidden" role="tablist" aria-label="Report">
        <div className="flex w-max gap-1">
          {TABS.map((t) => (
            <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} onClick={() => setTab(t.key)}
              className={cn("h-11 border-b-2 px-3 text-sm font-semibold", tab === t.key ? "border-primary text-foreground" : "border-transparent text-muted-foreground")}>
              {t.label}
            </button>
          ))}
        </div>
      </div>

      <section role="tabpanel" aria-busy={busy} className="rounded-xl border bg-card p-4 sm:p-5">
        {error && <p role="alert" className="flex gap-2 text-sm text-destructive"><AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />{error}</p>}
        {busy && !current && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Working out your books…</p>}
        {tab === "pnl" && current && <ProfitView data={current.data as ProfitAndLoss} />}
        {tab === "pnl" && current && <ProductProfit period={period} />}
        {tab === "balance_sheet" && current && <BalanceView data={current.data as BalanceSheet} />}
        {tab === "cash_flow" && current && <CashView data={current.data as CashFlow} />}
        {tab === "tax" && current && <TaxView data={current.data as TaxSummary & { settings: { registered: boolean; ratePercent: number; label: string } | null }} />}
        {tab === "exports" && <Exports period={period} businessName={business?.name ?? "business"} />}
        {current?.truncated && <p className="mt-3 text-xs text-muted-foreground">This business has more records than one report reads; the oldest are not included.</p>}
      </section>

      {usage?.limit != null && (
        <p className="text-xs text-muted-foreground print:hidden">
          {usage.used} of {usage.limit} reports used {usage.period === "monthly" ? "this month" : "today"}. Recording entries is unlimited. <Link href="/subscription" className="font-medium text-primary underline">Plans</Link>
        </p>
      )}
    </div>
  );
}

function ProfitView({ data: p }: { data: ProfitAndLoss }) {
  return (
    <div>
      <h2 className="font-display text-xl font-bold">Profit and loss</h2>
      <dl className="mt-3 divide-y text-sm">
        <Row label="Sales" amount={p.sales} />
        {p.refundsToCustomers ? <Row label="Refunds to customers" amount={p.refundsToCustomers} negative /> : null}
        <Row label="Cost of goods sold" amount={p.costOfSales} negative />
        <Row label="Gross profit" amount={p.grossProfit} strong />
        {p.otherIncome ? <Row label="Other income" amount={p.otherIncome} /> : null}
        {p.expenses.map((e) => <Row key={e.key} label={e.label} amount={e.amount} negative indent />)}
        <Row label="Net profit" amount={p.netProfit} strong />
      </dl>
      {p.taxOnSales ? <p className="mt-2 text-xs text-muted-foreground">Sales exclude {formatMoney(p.taxOnSales)} tax collected for the government.</p> : null}
      {p.incompleteSales > 0 && (
        <p className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
          {p.incompleteSales} sale{p.incompleteSales === 1 ? "" : "s"} included goods with no recorded cost, so profit shows higher than it really is. Give the cost when stock comes in (&ldquo;Received 20 bags rice for 6000 cedis&rdquo;).
        </p>
      )}
    </div>
  );
}

function ProductProfit({ period }: { period: string }) {
  const api = useOwnerApi();
  const [rows, setRows] = useState<ProductRow[] | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => { setRows(null); }, [period]);
  async function show() {
    setOpen(true);
    if (rows) return;
    try { setRows(((await api.getJson<{ data: ProductRow[] }>("/api/books", { report: "product_profit", period })).data)); }
    catch { setRows([]); }
  }
  return (
    <div className="mt-5 border-t pt-4">
      {!open ? (
        <button type="button" onClick={show} className="inline-flex h-11 items-center text-sm font-semibold text-primary underline-offset-4 hover:underline">Show profit by product</button>
      ) : !rows ? <p className="text-sm text-muted-foreground">Loading…</p> : !rows.length ? <p className="text-sm text-muted-foreground">No product sales in this period.</p> : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[420px] text-sm">
            <thead><tr className="border-b text-left text-muted-foreground"><th className="py-2 font-medium">Product</th><th className="py-2 text-right font-medium">Sold</th><th className="py-2 text-right font-medium">Sales</th><th className="py-2 text-right font-medium">Cost</th><th className="py-2 text-right font-medium">Profit</th></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.product} className="border-b">
                <td className="py-2">{r.product}</td><td className="py-2 text-right tabular">{r.quantity}</td>
                <td className="py-2 text-right tabular">{formatMoney(r.sales)}</td>
                <td className="py-2 text-right tabular">{r.incomplete ? <span className="text-amber-800">incomplete</span> : formatMoney(r.cost)}</td>
                <td className="py-2 text-right font-semibold tabular">{r.incomplete ? "—" : formatMoney(r.profit)}</td>
              </tr>))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function BalanceView({ data: b }: { data: BalanceSheet }) {
  return (
    <div>
      <h2 className="font-display text-xl font-bold">What the business owns and owes</h2>
      <div className="mt-3 grid gap-6 md:grid-cols-2">
        <dl className="divide-y text-sm">
          <dt className="pb-1 font-semibold">Owns</dt>
          {b.assets.map((a) => <Row key={a.key} label={a.label} amount={a.amount} indent />)}
          <Row label="Total owned" amount={b.totalAssets} strong />
        </dl>
        <dl className="divide-y text-sm">
          <dt className="pb-1 font-semibold">Owes</dt>
          {b.liabilities.length ? b.liabilities.map((l) => <Row key={l.key} label={l.label} amount={l.amount} indent />) : <dd className="py-2 pl-4 text-muted-foreground">Nothing</dd>}
          <Row label="Total owed" amount={b.totalLiabilities} strong />
          <dt className="pb-1 pt-4 font-semibold">Owner&apos;s share</dt>
          {b.equity.map((e) => <Row key={e.key} label={e.label} amount={e.amount} indent />)}
          <Row label="Total owner's share" amount={b.totalEquity} strong />
        </dl>
      </div>
      {b.warnings.map((w) => <p key={w} className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">{w}</p>)}
      <p className="mt-3 text-xs text-muted-foreground">Stock is valued at what it cost. Stock received without a cost is counted but not valued.</p>
    </div>
  );
}

function CashView({ data: c }: { data: CashFlow }) {
  return (
    <div>
      <h2 className="font-display text-xl font-bold">Money in each account</h2>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[440px] text-sm">
          <thead><tr className="border-b text-left text-muted-foreground"><th className="py-2 font-medium">Account</th><th className="py-2 text-right font-medium">Start</th><th className="py-2 text-right font-medium">In</th><th className="py-2 text-right font-medium">Out</th><th className="py-2 text-right font-medium">Now</th></tr></thead>
          <tbody>{c.accounts.map((a) => (
            <tr key={a.key} className="border-b">
              <td className="py-2 font-medium">{a.label}</td><td className="py-2 text-right tabular">{formatMoney(a.opening)}</td>
              <td className="py-2 text-right tabular text-money-in">{formatMoney(a.moneyIn)}</td><td className="py-2 text-right tabular text-money-out">{formatMoney(a.moneyOut)}</td>
              <td className={cn("py-2 text-right font-semibold tabular", a.closing < 0 && "text-money-out")}>{formatMoney(a.closing)}</td>
            </tr>))}
          </tbody>
        </table>
      </div>
      {c.byActivity.length > 0 && (
        <dl className="mt-4 divide-y text-sm">
          <dt className="pb-1 font-semibold">Where money came from and went</dt>
          {c.byActivity.map((a) => <Row key={a.label} label={a.label} amount={a.amount} indent />)}
        </dl>
      )}
      <p className="mt-3 text-xs text-muted-foreground">Entries without a payment method count as cash. Say &ldquo;by momo&rdquo; or &ldquo;by bank&rdquo; when recording.</p>
    </div>
  );
}

function TaxView({ data: t }: { data: TaxSummary & { settings: { registered: boolean; ratePercent: number; label: string } | null } }) {
  if (!t.settings?.registered) {
    return (
      <div>
        <h2 className="font-display text-xl font-bold">Tax</h2>
        <p className="mt-2 text-sm text-muted-foreground">Your business isn&apos;t set up as VAT-registered, so no tax is taken out of sales. Taxes you pay are counted as a cost.</p>
        <Link href="/profile#tax" className="mt-3 inline-flex h-11 items-center rounded-lg border px-4 text-sm font-semibold">Set up tax</Link>
      </div>
    );
  }
  return (
    <div>
      <h2 className="font-display text-xl font-bold">{t.settings.label} ({t.settings.ratePercent}%)</h2>
      <dl className="mt-3 divide-y text-sm">
        <Row label="Tax collected in sales" amount={t.taxOnSales} />
        <Row label="Tax paid" amount={t.taxPaid} negative />
        <Row label="Tax still owed" amount={t.owedAtEnd} strong />
      </dl>
      <p className="mt-3 text-xs text-muted-foreground">Sale amounts are treated as including tax. Tax you paid on purchases (input tax) isn&apos;t deducted here — your accountant can apply it from the purchases export.</p>
    </div>
  );
}

function Exports({ period, businessName }: { period: string; businessName: string }) {
  const api = useOwnerApi();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const files = [
    { report: "journal", label: "Journal (every entry, debits and credits)" },
    { report: "trial_balance", label: "Trial balance" },
    { report: "pnl", label: "Profit and loss" },
    { report: "balance_sheet", label: "Balance sheet" },
    { report: "cash_flow", label: "Cash, mobile money and bank" },
    { report: "stock", label: "Stock list and value" },
    { report: "owed", label: "Who owes you, and who you owe" },
    { report: "product_profit", label: "Profit by product" },
  ];
  const safeName = businessName.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40);
  async function get(report: string) {
    setBusy(report); setError(null);
    try { await api.download("/api/books", { report, period }, `${safeName}-${report}-${period}.csv`); }
    catch (e) { setError(e instanceof ApiError ? e.message : "Couldn't download."); }
    finally { setBusy(null); }
  }
  return (
    <div>
      <h2 className="font-display text-xl font-bold">For your accountant</h2>
      <p className="mt-1 text-sm text-muted-foreground">Spreadsheet files (CSV) for the selected period. Each download counts as one report.</p>
      <ul className="mt-3 divide-y">
        {files.map((f) => (
          <li key={f.report} className="flex items-center justify-between gap-3 py-2">
            <span className="text-sm">{f.label}</span>
            <button type="button" onClick={() => get(f.report)} disabled={!!busy}
              className="inline-flex h-11 shrink-0 items-center gap-2 rounded-lg border px-3 text-sm font-semibold disabled:opacity-60">
              {busy === f.report ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Download className="h-4 w-4" aria-hidden />} CSV
            </button>
          </li>
        ))}
      </ul>
      <button type="button" onClick={() => window.print()} className="mt-3 inline-flex h-11 items-center gap-2 rounded-lg border px-4 text-sm font-semibold">
        <Printer className="h-4 w-4" aria-hidden /> Print this page
      </button>
      {error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
    </div>
  );
}
