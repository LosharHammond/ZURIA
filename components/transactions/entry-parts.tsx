import { Package } from "lucide-react";
import { cn, formatMoney } from "@/lib/utils";
import { MONEY_IN_TYPES, MONEY_OUT_TYPES } from "@/types/domain";
import type { TransactionType } from "@/types/domain";

/** Short plain names for each kind of record, used across the app. */
export const KIND_LABEL: Record<TransactionType, string> = {
  sale: "Sale", expense: "Expense", debt: "Owes you", repayment: "Paid you back",
  stock_purchase: "Stock in", cost: "Bill", salary: "Wages", tax: "Tax",
  borrow_in: "You borrowed", borrow_out: "You lent", loan_repay_out: "Loan repaid",
  loan_collect_in: "Loan collected", investment: "Money put in", withdrawal: "Money taken out",
  refund_out: "Refund given", refund_in: "Refund received", transfer: "Money moved",
  credit_purchase: "Bought on credit", supplier_payment: "Paid supplier", stock_adjustment: "Stock change",
};

export type MoneyDirection = "in" | "out" | "none";
export const moneyDirection = (type: TransactionType): MoneyDirection =>
  MONEY_IN_TYPES.includes(type) ? "in" : MONEY_OUT_TYPES.includes(type) ? "out" : "none";

/** A count of goods — always shown as an outlined chip, never like money. */
export function QuantityChip({ quantity, unit, className }: {
  quantity: number;
  /** null = unit still needed; undefined = older record saved without a unit. */
  unit: string | null | undefined;
  className?: string;
}) {
  if (unit === undefined) {
    return (
      <span className={cn("inline-flex items-center gap-1 rounded-md border border-foreground/25 px-1.5 py-0.5 text-xs font-semibold tabular", className)}>
        <Package className="h-3 w-3" aria-hidden />{quantity}
      </span>
    );
  }
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-md border border-foreground/25 px-1.5 py-0.5 text-xs font-semibold tabular", className)}>
      <Package className="h-3 w-3" aria-hidden />
      {quantity}
      <span className={cn("font-normal", !unit && "text-amber-800")}>{unit ? (unit === "pieces" ? "pcs" : unit) : "unit?"}</span>
      <span className="sr-only">{unit ? "" : " — unit needed"}</span>
    </span>
  );
}

/** Money — set in the display face, coloured only by direction. */
export function Money({ amount, type, className }: { amount: number; type: TransactionType; className?: string }) {
  const dir = moneyDirection(type);
  return (
    <span className={cn("font-display font-bold tabular", dir === "in" && "text-money-in", dir === "out" && "text-money-out", className)}>
      {dir === "in" ? "+" : dir === "out" ? "−" : ""}{formatMoney(amount)}
      <span className="sr-only">{dir === "in" ? " money in" : dir === "out" ? " money out" : ""}</span>
    </span>
  );
}
