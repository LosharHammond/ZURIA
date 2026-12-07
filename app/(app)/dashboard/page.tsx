"use client";

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { format } from "date-fns";
import { TransactionComposer } from "@/components/transactions/transaction-composer";
import { RecentActivity } from "@/components/transactions/recent-activity";
import { HealthScore } from "@/components/dashboard/health-score";
import { FinanceBreakdown } from "@/components/dashboard/finance-breakdown";
import { BusinessTimeline, BusinessTimelineSkeleton } from "@/components/dashboard/business-timeline";
import { ChatChannels } from "@/components/ui/service-banner";
import { DashboardSkeleton, Skeleton } from "@/components/ui/skeleton";
import { useBusinessData } from "@/hooks/use-business-data";
import { useAuth } from "@/providers/auth-provider";
import { formatMoney, cn } from "@/lib/utils";
import type { TimelineEvent } from "@/lib/timeline";

// recharts is large; load it after the record box is usable.
const SalesChart = dynamic(
  () => import("@/components/dashboard/sales-chart").then((m) => ({ default: m.SalesChart })),
  { ssr: false, loading: () => <Skeleton className="h-64" /> },
);

function Figure({ label, value, tone }: { label: string; value: number; tone?: "in" | "out" | "net" }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={cn("mt-0.5 break-words font-display text-xl font-bold tabular sm:text-2xl",
        tone === "in" && "text-money-in", tone === "out" && "text-money-out", tone === "net" && value < 0 && "text-money-out")}>
        {formatMoney(value)}
      </dd>
    </div>
  );
}

export default function DashboardPage() {
  const data = useBusinessData();
  const { firebaseUser } = useAuth();
  const [timelineEvents, setTimelineEvents] = useState<TimelineEvent[]>([]);
  const [timelineLoading, setTimelineLoading] = useState(false);

  const businessId = data.business?.id;
  useEffect(() => {
    if (!businessId || data.loading || !firebaseUser) return;
    let cancelled = false;
    setTimelineLoading(true);
    firebaseUser.getIdToken()
      .then((token) => fetch(`/api/intelligence/timeline?businessId=${businessId}&days=14`, { headers: { Authorization: `Bearer ${token}` } }))
      .then((r) => (r.ok ? r.json() : []))
      .then((events: TimelineEvent[]) => { if (!cancelled) setTimelineEvents(events.slice(0, 4)); })
      .catch(() => { /* the story is optional on this page */ })
      .finally(() => { if (!cancelled) setTimelineLoading(false); });
    return () => { cancelled = true; };
  }, [businessId, data.loading, firebaseUser]);

  if (data.loading) return <DashboardSkeleton />;

  const owedToYou = data.debtOwed + data.loansGiven;
  const firstName = data.user?.ownerName?.split(" ")[0];

  return (
    <div className="space-y-8">
      <header>
        <p className="text-sm text-muted-foreground">{format(new Date(), "EEEE d MMMM")}{firstName ? ` · Hello, ${firstName}` : ""}</p>
        <h1 className="sr-only">Today at {data.business?.name ?? "your business"}</h1>
      </header>

      <TransactionComposer />

      {data.error && (
        <p role="alert" className="rounded-lg bg-destructive/10 p-3 text-sm text-destructive">
          Your records couldn&apos;t be loaded. Check your connection and{" "}
          <button type="button" className="font-semibold underline" onClick={() => data.refresh(true)}>try again</button>.
        </p>
      )}

      <section aria-labelledby="today-h">
        <h2 id="today-h" className="font-display text-xl font-bold">Today so far</h2>
        <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-4 rounded-xl border bg-card p-4 sm:grid-cols-4">
          <Figure label="Money in" value={data.moneyIn} tone="in" />
          <Figure label="Money out" value={data.moneyOut} tone="out" />
          <Figure label="Difference" value={data.netPosition} tone="net" />
          <Figure label="Sales" value={data.salesToday} />
        </dl>
        <p className="mt-2 text-xs text-muted-foreground">Stock received without a price is counted in Stock, not as money out.</p>
      </section>

      {(owedToYou > 0 || data.loansTaken > 0) && (
        <section aria-labelledby="owed-h" className="grid gap-3 sm:grid-cols-2">
          <h2 id="owed-h" className="sr-only">Money owed</h2>
          {owedToYou > 0 && (
            <Link href="/debts" className="rounded-xl border bg-card p-4 hover:border-primary">
              <p className="text-sm text-muted-foreground">People owe you</p>
              <p className="mt-1 font-display text-2xl font-bold tabular">{formatMoney(owedToYou)}</p>
              <p className="mt-1 text-sm font-medium text-primary underline-offset-4">See who owes you</p>
            </Link>
          )}
          {data.loansTaken > 0 && (
            <Link href="/debts" className="rounded-xl border bg-card p-4 hover:border-primary">
              <p className="text-sm text-muted-foreground">You still owe on loans</p>
              <p className="mt-1 font-display text-2xl font-bold tabular text-money-out">{formatMoney(data.loansTaken)}</p>
              <p className="mt-1 text-sm font-medium text-primary">See your loans</p>
            </Link>
          )}
        </section>
      )}

      <section aria-labelledby="recent-h">
        <div className="flex items-baseline justify-between">
          <h2 id="recent-h" className="font-display text-xl font-bold">Latest records</h2>
          <Link href="/transactions" className="inline-flex min-h-11 items-center text-sm font-medium text-primary">All records</Link>
        </div>
        <div className="mt-2"><RecentActivity transactions={data.transactions} limit={6} /></div>
      </section>

      <section aria-labelledby="week-h" className="space-y-4">
        <h2 id="week-h" className="font-display text-xl font-bold">This week</h2>
        <SalesChart data={data.chartData} />
        <div className="grid gap-4 lg:grid-cols-2">
          <HealthScore value={data.healthScore} breakdown={data.healthScoreBreakdown} plan={data.user?.subscriptionPlan ?? "free"} />
          <FinanceBreakdown
            stockCosts={data.stockCosts} salaryCosts={data.salaryCosts} taxCosts={data.taxCosts} fixedCosts={data.fixedCosts}
            borrowingsIn={data.borrowingsIn} borrowingsOut={data.borrowingsOut} loanRepaymentsOut={data.loanRepaymentsOut}
            loanCollectionsIn={data.loanCollectionsIn} investmentsIn={data.investmentsIn} withdrawalsOut={data.withdrawalsOut}
            refundsIn={data.refundsIn} refundsOut={data.refundsOut} loansGiven={data.loansGiven} loansTaken={data.loansTaken}
          />
        </div>
      </section>

      {(timelineLoading || timelineEvents.length > 0) && (
        <section aria-labelledby="story-h">
          <div className="flex items-baseline justify-between">
            <h2 id="story-h" className="font-display text-xl font-bold">Business story</h2>
            <Link href="/timeline" className="inline-flex min-h-11 items-center text-sm font-medium text-primary">See the full story</Link>
          </div>
          <div className="mt-2">
            {timelineLoading ? <BusinessTimelineSkeleton /> : (
              <BusinessTimeline events={timelineEvents} showViewAll={false} onViewAll={() => window.location.assign("/timeline")} />
            )}
          </div>
        </section>
      )}

      <ChatChannels />
    </div>
  );
}
