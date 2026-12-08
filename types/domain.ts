// ─── Business & User ──────────────────────────────────────────────────────────

export type BusinessCategory =
  | "provision"
  | "food"
  | "salon"
  | "barber"
  | "cosmetics"
  | "pharmacy"
  | "restaurant"
  | "spare-parts"
  | "hardware"
  | "momo"
  | "other";

export type PreferredLanguage = "english" | "twi" | "ga" | "ewe" | "hausa" | "fante";

// ─── Transaction Types ─────────────────────────────────────────────────────────
// Every business activity type, from simple sales to enterprise finance

export type TransactionType =
  | "sale"            // Selling goods/services → money in
  | "expense"         // General ad-hoc expense → money out
  | "debt"            // Customer owes you (credit sale, no cash yet)
  | "repayment"       // Customer pays back goods credit → money in
  | "stock_purchase"  // Buying inventory/goods to sell → money out
  | "cost"            // Fixed/recurring costs: rent, utilities → money out
  | "salary"          // Employee wages → money out
  | "tax"             // Tax, levy, GRA, customs → money out
  | "borrow_in"       // You took a loan from someone → money in, creates liability
  | "borrow_out"      // You lent money to someone → money out, creates receivable
  | "loan_repay_out"  // You pay back a loan you took → money out, reduces liability
  | "loan_collect_in" // You collect money you lent → money in, reduces receivable
  | "investment"      // Capital injected into business → money in
  | "withdrawal"      // Owner draws money from business → money out
  | "refund_out"      // You refund a customer → money out
  | "refund_in"       // Supplier/bank refunds you → money in
  | "transfer"        // Move between accounts (neutral, no net cash change)
  | "credit_purchase" // Bought goods/services on credit from a supplier → you owe them
  | "supplier_payment"// You pay a supplier you owe → money out, reduces what you owe
  | "stock_adjustment"; // Stock damaged, expired, used, missing, found or counted — no money

/** Why stock changed without a sale or purchase. */
export type StockAdjustmentReason = "damaged" | "expired" | "used" | "missing" | "found" | "counted";

export type PaymentMethod = "cash" | "momo" | "bank" | "unknown";

export type NotificationKind =
  | "sales_nudge"
  | "debt_reminder"
  | "expense_warning"
  | "low_stock"
  | "loan_due"
  | "summary";

export type SyncStatus = "pending" | "synced" | "failed";

// ─── Money-flow helpers ────────────────────────────────────────────────────────

export const MONEY_IN_TYPES: TransactionType[] = [
  "sale",
  "repayment",
  "borrow_in",
  "loan_collect_in",
  "investment",
  "refund_in",
];

export const MONEY_OUT_TYPES: TransactionType[] = [
  "expense",
  "stock_purchase",
  "cost",
  "salary",
  "tax",
  "borrow_out",
  "loan_repay_out",
  "withdrawal",
  "refund_out",
  "supplier_payment",
];

export const REVENUE_TYPES: TransactionType[] = ["sale", "repayment"];
export const OPERATING_COST_TYPES: TransactionType[] = ["expense", "stock_purchase", "cost", "salary", "tax"];
export const FINANCING_IN_TYPES: TransactionType[] = ["borrow_in", "loan_collect_in", "investment", "refund_in"];
export const FINANCING_OUT_TYPES: TransactionType[] = ["borrow_out", "loan_repay_out", "withdrawal", "refund_out"];

// ─── Human labels for each type ───────────────────────────────────────────────

export const TRANSACTION_TYPE_LABELS: Record<TransactionType, string> = {
  sale: "You sold something",
  expense: "You spent money",
  debt: "They owe you (credit)",
  repayment: "They paid you back",
  stock_purchase: "You bought goods",
  cost: "Business bill",
  salary: "Worker pay",
  tax: "Tax / Government levy",
  borrow_in: "You borrowed money",
  borrow_out: "You gave a loan",
  loan_repay_out: "You paid back a loan",
  loan_collect_in: "Got your loan money back",
  investment: "Money put in",
  withdrawal: "Money taken out",
  refund_out: "You gave a refund",
  refund_in: "You got a refund",
  transfer: "Money moved",
  credit_purchase: "Bought on credit",
  supplier_payment: "You paid a supplier",
  stock_adjustment: "Stock adjusted",
};

// ─── Subscription ─────────────────────────────────────────────────────────────

/**
 * ZURIA Subscription Plans
 * Recording entries is unlimited on every plan. Plans limit retrievals:
 * reports, statements, exports and chat reports.
 *  free       → Starter Ledger  — 15 retrievals/day
 *  growth     → ZURIA Growth    — GHS 25/month, 500 retrievals/month
 *  pro        → ZURIA Pro       — GHS 70/month, unlimited
 *  enterprise → ZURIA Enterprise— GHS 200/month, unlimited + multi-branch
 */
export type SubscriptionPlan = "free" | "growth" | "pro" | "enterprise";

export interface SubscriptionTier {
  plan: SubscriptionPlan;
  /** Marketing label shown to users */
  label: string;
  /** Sub-brand name e.g. "ZURIA Growth" */
  brand: string;
  /** Monthly price in GHS */
  priceGHS: number;
  /**
   * Annual price in GHS — equivalent to 10 months (2 months free).
   * null for free plan (no paid annual option).
   * This is the CANONICAL annual price used by both the UI and payment API.
   */
  annualPriceGHS: number | null;
  /**
   * Daily limit for "free", monthly limit for "growth", null = unlimited.
   * The period is stored in the plan itself so callers don't need to branch.
   */
  limitPeriod: "daily" | "monthly" | null;
  /** Retrievals (reports, statements, exports) allowed per period; null = unlimited. Entries are never limited. */
  messageLimit: number | null;
  features: string[];
  reports: ("daily" | "weekly" | "monthly" | "full_dashboard")[];
}

export const SUBSCRIPTION_TIERS: Record<SubscriptionPlan, SubscriptionTier> = {
  free: {
    plan: "free",
    label: "Starter Ledger",
    brand: "ZURIA Free",
    priceGHS: 0,
    annualPriceGHS: null,
    limitPeriod: "daily",
    messageLimit: 15,
    features: [
      "Text entries on web, Telegram and WhatsApp",
      "Natural-language entries (Ghanaian English and Pidgin), reviewed before saving",
      "Sales, expense & debt logging",
      "Simple debt tracking",
      "Daily business summary",
      "Weekly SMS-style report",
      "Basic business health score",
      "Low-stock alerts",
      "Unlimited entries",
      "15 reports, statements or exports per day",
    ],
    reports: ["daily", "weekly"],
  },
  growth: {
    plan: "growth",
    label: "ZURIA Growth",
    brand: "ZURIA Growth",
    priceGHS: 25,
    annualPriceGHS: 250,   // GHS 250/yr — 2 months free (10 × 25 = 250)
    limitPeriod: "monthly",
    messageLimit: 500,
    features: [
      "Everything in Starter Ledger",
      "Unlimited entries",
      "500 reports, statements or exports per month",
      "Profit & loss, balance sheet and cash flow",
      "Suppliers and goods bought on credit",
      "Smart transaction categorization",
      "Auto debt reminders via WhatsApp",
      "AI-generated sales insights in local language",
      "AI business tips daily",
      "Monthly profit reports",
      "Expense analysis & breakdown",
      "Top-selling products report",
      "Customer debt summaries",
      "Inventory tracking & restock predictions",
      "Low-stock forecasting",
      "Multi-device sync",
      "Export to PDF/Excel",
      "WhatsApp daily summaries",
      "Custom business name & branding",
    ],
    reports: ["daily", "weekly", "monthly"],
  },
  pro: {
    plan: "pro",
    label: "ZURIA Pro",
    brand: "ZURIA Pro",
    priceGHS: 70,
    annualPriceGHS: 700,   // GHS 700/yr — 2 months free (10 × 70 = 700)
    limitPeriod: null,
    messageLimit: null,
    features: [
      "Everything in ZURIA Growth",
      "Unlimited entries and reports",
      "AI detects unusual spending patterns",
      "AI cash-flow forecasting",
      "Predictive business health scoring",
      "AI profit leakage detection",
      "AI recommendations engine",
      "Advanced analytics dashboard",
      "Profit trends & peak sales hours",
      "Expense heatmaps",
      "Debt recovery probability scoring",
      "Customer purchase history & smart insights",
      "Loyal customer tracking",
      "Auto-generated invoices",
      "Smart recurring reminders",
      "Scheduled reports",
      "AI business coach (on-demand advice)",
      "Biometric login & cloud backup priority",
    ],
    reports: ["daily", "weekly", "monthly", "full_dashboard"],
  },
  enterprise: {
    plan: "enterprise",
    label: "ZURIA Enterprise",
    brand: "ZURIA Enterprise",
    priceGHS: 200,
    annualPriceGHS: 2000,  // GHS 2000/yr — 2 months free (10 × 200 = 2000)
    limitPeriod: null,
    messageLimit: null,
    features: [
      "Everything in ZURIA Pro",
      "Multi-branch management",
      "Consolidated analytics & regional dashboards",
      "Branch comparison AI",
      "Executive KPI dashboards",
      "AI growth forecasting",
      "Business valuation estimates",
      "Expansion recommendations",
      "Supplier management & purchase orders",
      "Bulk stock intelligence & supplier debt tracking",
      "Cash-flow simulations",
      "Tax estimation & audit logs",
      "Advanced financial exports",
      "Ask AI anything — natural language queries",
      "Approval systems",
      "POS, MoMo & bank integrations",
      "API access",
      "Dedicated support & onboarding assistance",
      "Data migration service",
    ],
    reports: ["daily", "weekly", "monthly", "full_dashboard"],
  },
};

// ─── User & Business ──────────────────────────────────────────────────────────

export interface AppUser {
  id: string;
  phoneNumber: string;
  ownerName: string;
  businessId?: string;
  onboardingComplete: boolean;
  preferredLanguage: PreferredLanguage;
  referralCode?: string;
  referralBalance?: number;
  referralCount?: number;          // all-time total
  referralMonthlyCount?: number;   // referrals this calendar month
  referralMonthlyResetKey?: string; // "YYYY-MM" — resets each new month
  /**
   * If set and in the future, this user has earned Growth features by
   * referring 30 people in the current calendar month.
   * Expires at midnight on the last day of the month.
   */
  referralUnlockExpiresAt?: string;
  referredBy?: string;
  whatsappPin?: string;
  // ── Subscription ─────────────────────────────────────────────────────────
  subscriptionPlan?: SubscriptionPlan;       // defaults to "free"
  subscriptionExpiresAt?: string | null;     // ISO timestamp; null on free (no expiry)
  /**
   * Message counter for the current period.
   * Free  → resets every calendar day  (reset key = "YYYY-MM-DD")
   * Growth→ resets every calendar month (reset key = "YYYY-MM")
   */
  whatsappMessageCount?: number;
  /** Retrieval usage (reports, statements, exports) — see lib/billing/retrievals.ts. */
  retrievalDayKey?: string;
  retrievalDayCount?: number;
  retrievalMonthKey?: string;
  retrievalMonthCount?: number;
  /** The period key when the counter was last reset. Format depends on plan:
   *  "YYYY-MM-DD" for free (daily reset) | "YYYY-MM" for growth (monthly reset) */
  whatsappMessageResetKey?: string;
  createdAt: string;
  updatedAt: string;
}

// ─── Referral ─────────────────────────────────────────────────────────────────

export interface Referral {
  id: string;
  referrerId: string;
  refereeId: string;      // Firebase UID of the new user
  refereePhone: string;   // Phone number of the new user
  amount: number;
  createdAt: string;
}

// ─── Payment claim (persisted when user sends "PAID GROWTH/PRO/ENTERPRISE") ──

export type PaymentClaimStatus = "pending" | "verified" | "rejected";

export interface PaymentClaim {
  id: string;
  userId: string;
  ownerName: string;
  phone: string;
  plan: SubscriptionPlan;
  annual: boolean;
  amount: number;          // GHS amount expected
  status: PaymentClaimStatus;
  businessName: string;
  claimedAt: string;       // ISO timestamp when user sent the claim
  verifiedAt?: string;     // ISO timestamp when admin activated the plan
  verifiedBy?: string;     // Admin UID who activated
}

// ─── Withdrawal ───────────────────────────────────────────────────────────────

export type WithdrawalMethod = "momo" | "bank";
export type WithdrawalNetwork = "MTN" | "Vodafone" | "AirtelTigo" | "Telecel";
export type WithdrawalStatus = "pending" | "processing" | "approved" | "rejected" | "failed";

export interface WithdrawalRequest {
  id: string;
  userId: string;
  ownerName: string;
  phoneNumber: string;
  amount: number;
  method: WithdrawalMethod;
  accountNumber: string;
  accountName: string;
  network?: WithdrawalNetwork;
  status: WithdrawalStatus;
  note?: string;
  paystackRecipientCode?: string;
  paystackTransferCode?: string;
  paystackReference?: string;
  createdAt: string;
  processedAt?: string;
}

export interface Business {
  id: string;
  ownerId: string;
  ownerName: string;
  name: string;
  category: BusinessCategory;
  location: string;
  preferredLanguage: PreferredLanguage;
  createdAt: string;
  updatedAt: string;
  /** Tax settings. Sale amounts are treated as including tax. */
  tax?: BusinessTaxSettings;
  /** Shown on receipts and invoices. */
  phone?: string;
  taxId?: string;
}

export interface BusinessTaxSettings {
  registered: boolean;
  /** Total rate in percent, e.g. 20 for Ghana VAT 15% + NHIL 2.5% + GETFund 2.5% (from 2026). */
  ratePercent: number;
  label: string;
  updatedAt: string;
}

/** Money the business owes a supplier for goods or services bought on credit. */
export interface Supplier {
  id: string;
  businessId: string;
  supplierName: string;
  originalAmount: number;
  outstandingAmount: number;
  paymentHistory: Array<{ id: string; transactionId: string; amount: number; createdAt: string }>;
  status: "open" | "paid";
  currency: "GHS, Cedis";
  createdAt: string;
  lastActivityAt: string;
  syncStatus: SyncStatus;
}

// ─── Transaction ──────────────────────────────────────────────────────────────

export interface Transaction {
  id: string;
  businessId: string;
  userId: string;
  type: TransactionType;
  amount: number;
  quantity: number | null;
  productName: string | null;
  customerName: string | null;
  customerNameNormalized: string | null;
  category: string;
  paymentMethod: PaymentMethod;
  currency: "GHS, Cedis";
  notes: string;
  rawText: string;
  confidence: number;
  createdAt: string;
  synced?: string;
  syncStatus: SyncStatus;
  source: "manual" | "voice" | "imported" | "system";
  /** Reviewed entry (idempotency receipt) this transaction was saved with. */
  entryId?: string;
  channel?: "web" | "telegram" | "whatsapp";
  /** Unit stated for the quantity, e.g. "kg". Never converted. */
  unit?: string | null;
  /** Exact records this transaction changed, so it can be reversed precisely. */
  effects?: {
    inventoryItemId?: string;
    inventoryDelta?: number;
    debtId?: string;
    loanId?: string;
    supplierId?: string;
    /** Costed units and value that left (or entered) stock, for exact undo. */
    costedQuantityDelta?: number;
    costedValueDelta?: number;
  };
  /** Stock adjustments only: why the stock changed. */
  adjustmentReason?: StockAdjustmentReason;
  /** Signed stock change applied (sales negative). Set by the ledger. */
  stockDelta?: number;
  /** Cost of the goods that left stock (sales, credit sales, losses), at average cost. */
  cogs?: number;
  /** True when some of the goods had no recorded cost, so profit is incomplete. */
  cogsIncomplete?: boolean;
  /** Output tax included in a sale, when the business is tax-registered. */
  taxAmount?: number;
  /** Where a "tax" payment is booked: against tax owed, or as a cost. */
  taxAccount?: "liability" | "expense";
  /** Reversed transactions are kept for history but excluded from totals. */
  deleted?: boolean;
  deletedAt?: string;
  deletedReason?: "user_undo" | "duplicate" | "correction";
  reversalId?: string;
}

// ─── Debt (customer owes you for goods on credit) ─────────────────────────────

export interface Debt {
  id: string;
  businessId: string;
  customerName: string | null;
  originalAmount: number;
  outstandingAmount: number;
  repaymentHistory: DebtRepayment[];
  status: "open" | "paid";
  currency: "GHS, Cedis";
  lastActivityAt: string;
  createdAt: string;
  synced?: string;
  syncStatus: SyncStatus;
}

export interface DebtRepayment {
  id: string;
  amount: number;
  currency: "GHS, Cedis";
  createdAt: string;
  transactionId?: string;
}

// ─── Loan (cash loans: you borrow or you lend) ────────────────────────────────

export interface Loan {
  id: string;
  businessId: string;
  direction: "given" | "taken"; // given = you lent money, taken = you borrowed
  counterpartyName: string | null;
  originalAmount: number;
  outstandingAmount: number;
  repaymentHistory: LoanRepayment[];
  status: "open" | "settled";
  currency: "GHS, Cedis";
  notes: string;
  lastActivityAt: string;
  createdAt: string;
  synced?: string;
  syncStatus: SyncStatus;
}

export interface LoanRepayment {
  id: string;
  amount: number;
  createdAt: string;
  transactionId?: string;
}

// ─── Inventory ────────────────────────────────────────────────────────────────

export interface InventoryItem {
  id: string;
  businessId: string;
  productName: string | null;
  quantity: number | null;
  /** Unit the quantity is counted in (never converted). */
  unit?: string | null;
  /** Units whose cost is known, and their total cost — gives the average cost. */
  costedQuantity?: number;
  costedValue?: number;
  /** Owner's usual selling price per unit (display only; never used to fill entries). */
  sellingPrice?: number | null;
  lowStockThreshold: number;
  currency: "GHS, Cedis";
  updatedAt: string;
  createdAt: string;
  synced?: string;
  syncStatus: SyncStatus;
}

// ─── Daily Summary ────────────────────────────────────────────────────────────

export interface DailySummary {
  id: string;
  businessId: string;
  date: string;
  moneyIn: number;
  moneyOut: number;
  salesRevenue: number;
  operatingCosts: number;
  borrowingsIn: number;
  lendingsOut: number;
  estimatedProfit: number;
  currency: "GHS, Cedis";
  topProduct?: string;
  warning?: string;
  generatedText: string;
  createdAt: string;
  synced?: string;
  syncStatus: SyncStatus;
}

// ─── Smart Notification ───────────────────────────────────────────────────────

export interface SmartNotification {
  id: string;
  businessId: string;
  kind: NotificationKind;
  title: string;
  message: string;
  severity: "info" | "warning" | "success";
  read: boolean;
  createdAt: string;
  synced?: string;
  syncStatus: SyncStatus;
}

// ─── Dashboard ────────────────────────────────────────────────────────────────

export interface ChartPoint {
  label: string;
  sales: number;
  expenses: number;
  net: number;
  borrowings: number;
}

export interface DashboardData {
  moneyIn: number;
  moneyOut: number;
  netPosition: number;
  salesToday: number;
  repayments: number;
  expensesToday: number;
  stockCosts: number;
  salaryCosts: number;
  taxCosts: number;
  fixedCosts: number;
  borrowingsIn: number;
  borrowingsOut: number;
  loanRepaymentsOut: number;
  loanCollectionsIn: number;
  investmentsIn: number;
  withdrawalsOut: number;
  refundsIn: number;
  refundsOut: number;
  debtOwed: number;
  loansGiven: number;
  loansTaken: number;
  netReceivables: number;
  netLiabilities: number;
  healthScore: { score: number; trend: "up" | "down" | "stable" };
  currency: "GHS, Cedis";
  recentTransactions: Transaction[];
  chartData: ChartPoint[];
  summary: DailySummary;
  syncStatus: SyncStatus;
}

// ─── Paystack Payment Session ─────────────────────────────────────────────────

export type PaystackPaymentStatus = "pending" | "success" | "failed" | "abandoned";

export interface PaystackPayment {
  id: string;                  // Firestore doc ID (= reference)
  reference: string;           // Paystack payment reference
  userId: string;
  phone: string;
  plan: SubscriptionPlan;
  annual: boolean;
  amountGHS: number;
  status: PaystackPaymentStatus;
  authorizationUrl: string;
  accessCode: string;
  createdAt: string;
  paidAt?: string;
  channel?: string;            // "mobile_money" | "card" | "bank_transfer"
  paystackStatus?: string;     // raw Paystack status string
}

// ─── Payment Ledger (immutable financial audit trail) ────────────────────────
//
// Every subscription payment lifecycle event is stored here as an immutable
// append-only document.  The ledger is the SOLE authoritative source of truth
// for subscription payment history — never derive subscription state from the
// mutable `payments` doc or the `users.subscriptionPlan` field alone.
//
// Doc ID format: `${paystackReference}_${eventType}` — deterministic so the
// same (reference, event) pair can never be written twice regardless of how
// many concurrent webhook deliveries or verify-API calls arrive.
//
// NEVER update or delete documents in this collection.

export type PaymentEventType =
  | "PAYMENT_INITIATED"      // Paystack checkout session created
  | "PAYMENT_SUCCESS"        // Paystack confirmed the charge succeeded
  | "PAYMENT_FAILED"         // Charge failed, was abandoned, or amount mismatched
  | "SUBSCRIPTION_ACTIVATED" // User subscription record updated after a success
  | "SUBSCRIPTION_EXPIRED"   // Subscription expiry detected (lazy or cron-emitted)
  | "SUBSCRIPTION_RENEWED"   // Renewal of an already-active subscription
  | "SUBSCRIPTION_CANCELLED"; // Subscription explicitly cancelled

export interface PaymentLedgerEntry {
  /** Deterministic Firestore doc ID: `${paystackReference}_${eventType}` */
  id: string;
  /** Paystack transaction reference string, e.g. "ZURIA-XXX-YYY" */
  paystackReference: string;
  /** Paystack numeric transaction ID from webhook data.id (for deduplication) */
  paystackTransactionId?: string;
  /** Firebase UID of the paying user */
  userId: string;
  /** Subscription plan being purchased */
  plan: SubscriptionPlan;
  /** Whether this is an annual billing cycle */
  annual: boolean;
  /** Charge amount in Ghana Cedis */
  amountGHS: number;
  currency: "GHS";
  eventType: PaymentEventType;
  status: "pending" | "success" | "failed";
  /** Origin of the financial event */
  source: "webhook" | "verify_api" | "admin" | "system" | "queue";
  /** Payment channel reported by Paystack: "mobile_money" | "card" | "bank_transfer" */
  channel?: string;
  /** ISO timestamp when the activated subscription expires (SUBSCRIPTION_ACTIVATED only) */
  subscriptionExpiresAt?: string;
  /** Human-readable failure reason (PAYMENT_FAILED only) */
  failureReason?: string;
  /** Idempotency key — equals `id`. One ledger entry per (reference, eventType). */
  idempotencyKey: string;
  createdAt: string;
  /** Immutability marker — this collection is append-only. Never update or delete. */
  _immutable: true;
}

// ─── Withdrawal event ledger ──────────────────────────────────────────────────
//
// Append-only audit trail for referral earnings withdrawal lifecycle events.
// Collection: `withdrawal_events`  (see collections.ts → withdrawalEvents)
// Doc ID: `${withdrawalId}_${eventType}` — deterministic and idempotent.
//
// NEVER update or delete documents in this collection.

export type WithdrawalEventType =
  | "WITHDRAWAL_REQUESTED"   // User submitted a withdrawal request
  | "WITHDRAWAL_APPROVED"    // Admin approved + Paystack transfer initiated
  | "WITHDRAWAL_REJECTED"    // Admin rejected; balance restored
  | "WITHDRAWAL_FAILED";     // Paystack transfer failed; balance restored

export interface WithdrawalLedgerEntry {
  /** Deterministic Firestore doc ID: `${withdrawalId}_${eventType}` */
  id: string;
  withdrawalId: string;
  userId: string;
  ownerName: string;
  amountGHS: number;
  network: string;
  accountNumber: string;
  accountName: string;
  eventType: WithdrawalEventType;
  status: "pending" | "approved" | "rejected" | "failed";
  /** Admin UID for approve/reject events; "system" for user-initiated requests */
  actorId: string;
  note?: string;
  /** Idempotency key — equals `id`. One ledger entry per (withdrawalId, eventType). */
  idempotencyKey: string;
  createdAt: string;
  /** Immutability marker — this collection is append-only. Never update or delete. */
  _immutable: true;
}

// ─── Parser output ────────────────────────────────────────────────────────────

export interface ParsedTransaction {
  type: TransactionType;
  amount: number;
  quantity: number | null;
  productName: string | null;
  customerName: string | null;
  customerNameNormalized: string | null;
  currency: "GHS, Cedis";
  category: string;
  paymentMethod: PaymentMethod;
  notes: string;
  confidence: number;
  syncStatus: SyncStatus;
  parserSignals?: string[];
}
