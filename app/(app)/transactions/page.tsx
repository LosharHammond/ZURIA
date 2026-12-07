"use client";

import { TransactionComposer } from "@/components/transactions/transaction-composer";
import { RecentActivity } from "@/components/transactions/recent-activity";
import { PageSkeleton } from "@/components/ui/skeleton";
import { useBusinessData } from "@/hooks/use-business-data";

export default function TransactionsPage() {
  const { transactions, loading } = useBusinessData();
  return (
    <div className="space-y-8">
      <TransactionComposer headingLevel="h1" />
      <section aria-labelledby="records-h">
        <h2 id="records-h" className="font-display text-xl font-bold">Records</h2>
        <p className="mt-1 text-sm text-muted-foreground">Undo an entry to correct it. Undone entries stay in your history but no longer count.</p>
        <div className="mt-3">{loading ? <PageSkeleton rows={5} /> : <RecentActivity transactions={transactions} limit={100} />}</div>
      </section>
    </div>
  );
}
