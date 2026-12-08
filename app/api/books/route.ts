/**
 * GET /api/books — financial statements and exports for one business.
 *
 *   ?businessId=…&report=pnl|balance_sheet|cash_flow|trial_balance|stock|
 *                       product_profit|tax|owed|statement|journal
 *   &period=today|week|month|last_month|year|all  (or &from=…&to=… ISO dates)
 *   &name=…&kind=customer|supplier                 (statements)
 *   &format=json|csv
 *
 * Each request counts as one retrieval against the plan (entries are never
 * limited). Owner-only via `ownerId`.
 */

import { z } from "zod";
import { loadBooks } from "@/lib/accounting/data";
import {
  balanceSheet, balancesOwed, cashFlow, periodFor, productProfit, profitAndLoss, statementFor, stockReport,
  taxSummary, trialBalance, type Period, type PeriodKey,
} from "@/lib/accounting/reports";
import { ACCOUNTS, journal } from "@/lib/accounting/journal";
import { consumeRetrieval, retrievalLimitMessage } from "@/lib/billing/retrievals";
import { noStore, requireOwner } from "@/lib/server/owner";
import { rateLimit } from "@/lib/rate-limit";
import { toCsv } from "@/lib/accounting/csv";

export const dynamic = "force-dynamic";

const query = z.object({
  businessId: z.string().min(1).max(120),
  report: z.enum(["pnl", "balance_sheet", "cash_flow", "trial_balance", "stock", "product_profit", "tax", "owed", "statement", "journal"]),
  period: z.enum(["today", "week", "month", "last_month", "year", "all"]).default("month"),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  name: z.string().trim().min(1).max(120).optional(),
  kind: z.enum(["customer", "supplier"]).optional(),
  format: z.enum(["json", "csv"]).default("json"),
});

function resolvePeriod(q: z.infer<typeof query>): Period {
  if (q.from && q.to) {
    const to = new Date(`${q.to}T00:00:00.000Z`);
    to.setUTCDate(to.getUTCDate() + 1); // inclusive end date
    return { from: `${q.from}T00:00:00.000Z`, to: to.toISOString() };
  }
  return periodFor(q.period as PeriodKey);
}

export async function GET(req: Request) {
  const params = Object.fromEntries(new URL(req.url).searchParams);
  const parsed = query.safeParse(params);
  if (!parsed.success) return noStore({ error: "That report request isn't valid." }, 400);
  const q = parsed.data;
  if (q.report === "statement" && (!q.name || !q.kind)) return noStore({ error: "Choose a customer or supplier." }, 400);

  const owner = await requireOwner(req, q.businessId);
  if (owner instanceof Response) return owner;
  if (!rateLimit(`books:${owner.uid}`, 60, 60_000).allowed) return noStore({ error: "Please wait a moment and try again." }, 429);

  const usage = await consumeRetrieval(owner.uid, owner.plan);
  if (!usage.allowed) return noStore({ error: retrievalLimitMessage(usage), code: "retrieval_limit", usage }, 402);

  const books = await loadBooks(owner.business);
  const period = resolvePeriod(q);
  const t = books.transactions;
  let data: unknown;
  let rows: Array<Record<string, string | number | null>> = [];

  switch (q.report) {
    case "pnl": {
      const p = profitAndLoss(t, period);
      data = p;
      rows = [
        { line: "Sales", amount: p.sales }, { line: "Refunds to customers", amount: -p.refundsToCustomers },
        { line: "Net sales", amount: p.netSales }, { line: "Cost of goods sold", amount: -p.costOfSales },
        { line: "Gross profit", amount: p.grossProfit }, { line: "Other income", amount: p.otherIncome },
        ...p.expenses.map((e) => ({ line: e.label, amount: -e.amount })),
        { line: "Net profit", amount: p.netProfit }, { line: "Tax collected in sales (not income)", amount: p.taxOnSales },
      ];
      break;
    }
    case "balance_sheet": {
      const b = balanceSheet(t, period.to);
      data = b;
      rows = [
        ...b.assets.map((l) => ({ section: "Owns", line: l.label, amount: l.amount })),
        { section: "Owns", line: "Total", amount: b.totalAssets },
        ...b.liabilities.map((l) => ({ section: "Owes", line: l.label, amount: l.amount })),
        { section: "Owes", line: "Total", amount: b.totalLiabilities },
        ...b.equity.map((l) => ({ section: "Owner's share", line: l.label, amount: l.amount })),
        { section: "Owner's share", line: "Total", amount: b.totalEquity },
      ];
      break;
    }
    case "cash_flow": {
      const c = cashFlow(t, period);
      data = c;
      rows = c.accounts.map((a) => ({ account: a.label, opening: a.opening, money_in: a.moneyIn, money_out: a.moneyOut, closing: a.closing }));
      break;
    }
    case "trial_balance":
      data = trialBalance(t, period.to);
      rows = data as typeof rows;
      break;
    case "stock": {
      const s = stockReport(books.inventory);
      data = s;
      rows = s.rows.map((r) => ({ product: r.product, unit: r.unit, quantity: r.quantity, average_cost: r.averageCost, stock_value: r.stockValue, selling_price: r.sellingPrice, units_without_cost: r.uncostedQuantity }));
      break;
    }
    case "product_profit":
      data = productProfit(t, period);
      rows = (data as ReturnType<typeof productProfit>).map((r) => ({ product: r.product, quantity: r.quantity, sales: r.sales, cost: r.cost, profit: r.profit, cost_incomplete: r.incomplete ? "yes" : "no" }));
      break;
    case "tax":
      data = { ...taxSummary(t, period), settings: books.business.tax ?? null };
      rows = [data as Record<string, number>].map((x) => ({ tax_on_sales: x.taxOnSales, tax_paid: x.taxPaid, owed_at_end: x.owedAtEnd }));
      break;
    case "owed": {
      const o = balancesOwed(books.debts, books.suppliers, books.loans);
      data = o;
      rows = [
        ...o.receivables.map((r) => ({ kind: "Customer owes you", name: r.name, amount: r.outstanding })),
        ...o.payables.map((r) => ({ kind: "You owe supplier", name: r.name, amount: r.outstanding })),
        ...o.loansGiven.map((r) => ({ kind: "Loan you gave", name: r.name, amount: r.outstanding })),
        ...o.loansTaken.map((r) => ({ kind: "Loan you took", name: r.name, amount: r.outstanding })),
      ];
      break;
    }
    case "statement": {
      const s = statementFor(t, q.name!, q.kind!);
      data = s;
      rows = s.lines.map((l) => ({ date: l.date.slice(0, 10), description: l.description, charge: l.charge, payment: l.payment, balance: l.balance }));
      break;
    }
    case "journal": {
      const entries = journal(t).filter((e) => e.date >= period.from && e.date < period.to);
      data = entries;
      rows = entries.flatMap((e) => e.lines.map((l) => ({
        date: e.date.slice(0, 10), transaction: e.transactionId, memo: e.memo, account_code: ACCOUNTS[l.account].code,
        account: ACCOUNTS[l.account].name, debit: l.debit || null, credit: l.credit || null,
      })));
      break;
    }
  }

  if (q.format === "csv") {
    const name = `zuria-${q.report}-${period.from.slice(0, 10)}.csv`.replace(/[^\w.-]/g, "");
    return new Response(toCsv(rows), {
      headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "no-store" },
    });
  }
  return noStore({ report: q.report, period, data, usage, truncated: books.truncated });
}
