/**
 * Chat versions of the financial statements. Figures come only from the
 * derived books (lib/accounting); the language model never writes them.
 */

import { formatMoney } from "@/lib/utils";
import { balanceSheet, balancesOwed, cashFlow, periodFor, profitAndLoss, stockReport } from "@/lib/accounting/reports";
import type { Books } from "@/lib/accounting/data";
import { safe } from "./format";

const title = (s: string) => s.replace(/\b\w/g, (c) => c.toUpperCase());

export function fmtProfit(books: Books): string {
  const p = profitAndLoss(books.transactions, periodFor("month"));
  const lines = [
    `📊 *Profit this month — ${safe(books.business.name)}*`, "",
    `Sales: ${formatMoney(p.netSales)}`,
    `Cost of goods sold: ${formatMoney(p.costOfSales)}`,
    `*Gross profit: ${formatMoney(p.grossProfit)}*`,
  ];
  if (p.otherIncome) lines.push(`Other income: ${formatMoney(p.otherIncome)}`);
  if (p.expenses.length) {
    lines.push("", "Expenses:");
    p.expenses.forEach((e) => lines.push(`• ${e.label}: ${formatMoney(e.amount)}`));
  }
  lines.push("", `*Net profit: ${formatMoney(p.netProfit)}*`);
  if (p.taxOnSales) lines.push(`_Sales exclude ${formatMoney(p.taxOnSales)} tax collected._`);
  if (p.incompleteSales) {
    lines.push("", `⚠️ ${p.incompleteSales} sale${p.incompleteSales === 1 ? "" : "s"} had goods with no recorded cost, so profit is higher than it really is. Record what stock costs when it comes in.`);
  }
  return lines.join("\n");
}

export function fmtBalanceSheet(books: Books): string {
  const tomorrow = periodFor("today").to;
  const b = balanceSheet(books.transactions, tomorrow);
  const lines = [`🧾 *What the business owns and owes — ${safe(books.business.name)}*`, "", "*Owns:*"];
  b.assets.forEach((a) => lines.push(`• ${a.label}: ${formatMoney(a.amount)}`));
  lines.push(`Total: ${formatMoney(b.totalAssets)}`, "", "*Owes:*");
  if (b.liabilities.length) b.liabilities.forEach((l) => lines.push(`• ${l.label}: ${formatMoney(l.amount)}`));
  else lines.push("• Nothing");
  lines.push(`Total: ${formatMoney(b.totalLiabilities)}`, "", `*Owner's share: ${formatMoney(b.totalEquity)}*`);
  b.warnings.forEach((w) => lines.push("", `⚠️ ${w}`));
  return lines.join("\n");
}

export function fmtAccounts(books: Books): string {
  const cf = cashFlow(books.transactions, periodFor("today"));
  const lines = [`💵 *Money balances — ${safe(books.business.name)}*`, ""];
  cf.accounts.forEach((a) => lines.push(`• ${a.label}: ${formatMoney(a.closing)} (today in ${formatMoney(a.moneyIn)}, out ${formatMoney(a.moneyOut)})`));
  lines.push("", "_Entries without a payment method count as cash. Say \"by momo\" or \"by bank\" when recording._");
  if (cf.accounts.some((a) => a.closing < 0)) lines.push("", "⚠️ A balance is below zero. Record the money you started with, e.g. _I had 500 cedis in my drawer_.");
  return lines.join("\n");
}

export function fmtSuppliers(books: Books): string {
  const owed = balancesOwed(books.debts, books.suppliers, books.loans).payables;
  if (!owed.length) return "✅ You don't owe any suppliers right now.\n\n_Record goods bought on credit like: \"Bought 20 bags rice on credit from Kofi for 6000 cedis\"._";
  const total = owed.reduce((s, o) => s + o.outstanding, 0);
  return [`🚚 *You owe suppliers ${formatMoney(total)}*`, "", ...owed.map((o) => `• ${safe(title(o.name))}: ${formatMoney(o.outstanding)}`),
    "", "_When you pay, send e.g. \"Paid Kofi 2000 cedis\"._"].join("\n");
}

export function fmtStockValue(books: Books): string {
  const s = stockReport(books.inventory);
  if (!s.rows.length) return "📦 No stock recorded yet. Send e.g. _Received 20 bags of rice for 6000 cedis_.";
  const lines = [`📦 *Stock — ${safe(books.business.name)}*`, ""];
  for (const r of s.rows.slice(0, 30)) {
    const unit = r.unit && r.unit !== "pieces" ? ` ${r.unit}` : "";
    const value = r.averageCost !== null ? ` · worth ${formatMoney(r.stockValue)}` : "";
    lines.push(`${r.low ? "⚠️" : "•"} ${safe(r.product)}: ${r.quantity}${unit}${value}${r.uncostedQuantity ? " (cost unknown for some)" : ""}`);
  }
  lines.push("", `*Stock value at cost: ${formatMoney(s.totalValue)}*`);
  if (s.uncostedItems) lines.push(`_${s.uncostedItems} item${s.uncostedItems === 1 ? " has" : "s have"} units with no recorded cost._`);
  return lines.join("\n");
}
