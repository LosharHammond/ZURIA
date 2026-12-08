"use client";

import { DebtList } from "@/components/debts/debt-list";
import { LoanList } from "@/components/debts/loan-list";
import { SupplierList } from "@/components/debts/supplier-list";
import { PageSkeleton } from "@/components/ui/skeleton";
import { useBusinessData } from "@/hooks/use-business-data";
import { formatMoney } from "@/lib/utils";

export default function DebtsPage() {
  const { debts, loans, suppliers, debtOwed, loansGiven, loansTaken, loading } = useBusinessData();
  if (loading) return <PageSkeleton rows={5} />;
  const supplierOwed = suppliers.reduce((s, x) => s + x.outstandingAmount, 0);

  return (
    <div className="space-y-8">
      <header>
        <h1 className="font-display text-3xl font-bold">Debts, suppliers and loans</h1>
        <p className="mt-1 text-sm text-muted-foreground">Who owes you, who you owe, and money lent or borrowed.</p>
      </header>

      <dl className="grid grid-cols-2 gap-4 rounded-xl border bg-card p-4 sm:grid-cols-4">
        <Figure label="Customers owe you" value={debtOwed} />
        <Figure label="You lent" value={loansGiven} />
        <Figure label="You owe suppliers" value={supplierOwed} out />
        <Figure label="You borrowed" value={loansTaken} out />
      </dl>

      <section aria-labelledby="cust-h">
        <h2 id="cust-h" className="mb-3 font-display text-xl font-bold">Customers who owe you</h2>
        <DebtList debts={debts} />
      </section>
      <section aria-labelledby="sup-h">
        <h2 id="sup-h" className="mb-3 font-display text-xl font-bold">Suppliers you owe</h2>
        <SupplierList suppliers={suppliers} />
      </section>
      <section aria-labelledby="loan-h">
        <h2 id="loan-h" className="mb-3 font-display text-xl font-bold">Loans</h2>
        <LoanList loans={loans} />
      </section>
    </div>
  );
}

function Figure({ label, value, out }: { label: string; value: number; out?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={`mt-0.5 break-words font-display text-xl font-bold tabular ${out && value > 0 ? "text-money-out" : ""}`}>{formatMoney(value)}</dd>
    </div>
  );
}
