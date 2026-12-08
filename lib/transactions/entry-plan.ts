/**
 * Entry plans: the typed structure Groq proposes for a message, and the
 * deterministic review that decides whether it is complete enough to save.
 *
 * Groq interprets language. This module does not: it checks the proposal
 * against the user's own words. Every clause must be accounted for, every
 * number used must appear in the clauses it came from, a quantity can never
 * double as money, money must be in GHS, and units are never assumed.
 * Anything that fails becomes a short question and blocks saving.
 */

import { z } from "zod";
import type { TransactionType } from "@/types/domain";
import type { LedgerAction } from "@/lib/ledger/core";
import { baseProductName, similarName, type EntryBusinessContext } from "./business-context";

export const TRANSACTION_TYPES = [
  "sale", "expense", "debt", "repayment", "stock_purchase", "cost", "salary", "tax",
  "borrow_in", "borrow_out", "loan_repay_out", "loan_collect_in", "investment",
  "withdrawal", "refund_out", "refund_in", "transfer",
  "credit_purchase", "supplier_payment", "stock_adjustment",
] as const satisfies readonly TransactionType[];

export const ADJUSTMENTS = ["damaged", "expired", "used", "missing", "found", "counted"] as const;

export const QUERY_KINDS = [
  "summary", "debts", "loans", "stock", "weekly_report", "monthly_report", "full_dashboard", "referral",
  "profit", "balance_sheet", "accounts", "suppliers",
] as const;
export const COMMANDS = ["help", "subscribe", "undo", "cancel", "confirm", "lock"] as const;
export type QueryKind = (typeof QUERY_KINDS)[number];
export type Command = (typeof COMMANDS)[number];

const positive = z.number().finite().positive().max(1_000_000_000);
const name = z.string().trim().min(1).max(120);
export const MAX_ENTRY_TEXT = 2000;
export const MAX_ENTRY_DRAFT = 4000;
export const MAX_ENTRY_ACTIONS = 20;

export const planActionSchema = z.object({
  type: z.enum(TRANSACTION_TYPES),
  clauses: z.array(z.number().int().min(0).max(39)).min(1).max(6),
  quantity: z.number().finite().min(0).max(1_000_000_000).nullable(),
  unit: z.string().trim().min(1).max(40).nullable(),
  productName: name.nullable(),
  productMention: name.nullable().optional(),
  unitPrice: positive.nullable(),
  amount: positive.nullable(),
  currency: z.string().trim().min(1).max(20).nullable(),
  customerName: name.nullable(),
  personMention: name.nullable().optional(),
  paymentMethod: z.enum(["cash", "momo", "bank", "unknown"]),
  adjustment: z.enum(ADJUSTMENTS).nullable(),
  costSkipped: z.boolean(),
}).strict();

export const planSchema = z.object({
  kind: z.enum(["record", "query", "command", "chat"]),
  query: z.enum(QUERY_KINDS).nullable(),
  command: z.enum(COMMANDS).nullable(),
  reply: z.string().trim().max(700).nullable(),
  clauses: z.array(z.object({
    text: z.string().min(1).max(MAX_ENTRY_TEXT),
    role: z.enum(["action", "detail", "not_business", "unclear"]),
  }).strict()).max(40),
  actions: z.array(planActionSchema).max(MAX_ENTRY_ACTIONS),
  questions: z.array(z.object({
    action: z.number().int().min(0).max(MAX_ENTRY_ACTIONS - 1).nullable(),
    text: z.string().trim().min(1).max(240),
  }).strict()).max(MAX_ENTRY_ACTIONS),
}).strict();

export type PlanAction = z.infer<typeof planActionSchema>;
export type EntryPlan = z.infer<typeof planSchema>;

/** JSON Schema for Groq strict structured output; mirrors planSchema. */
export const planJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["kind", "query", "command", "reply", "clauses", "actions", "questions"],
  properties: {
    kind: { type: "string", enum: ["record", "query", "command", "chat"] },
    query: { type: ["string", "null"], enum: [...QUERY_KINDS, null] },
    command: { type: ["string", "null"], enum: [...COMMANDS, null] },
    reply: { type: ["string", "null"] },
    clauses: {
      type: "array",
      items: {
        type: "object", additionalProperties: false, required: ["text", "role"],
        properties: {
          text: { type: "string" },
          role: { type: "string", enum: ["action", "detail", "not_business", "unclear"] },
        },
      },
    },
    actions: {
      type: "array",
      items: {
        type: "object", additionalProperties: false,
        required: ["type", "clauses", "quantity", "unit", "productName", "productMention", "unitPrice", "amount", "currency", "customerName", "personMention", "paymentMethod", "adjustment", "costSkipped"],
        properties: {
          type: { type: "string", enum: [...TRANSACTION_TYPES] },
          clauses: { type: "array", items: { type: "integer" } },
          quantity: { type: ["number", "null"] },
          unit: { type: ["string", "null"] },
          productName: { type: ["string", "null"] },
          productMention: { type: ["string", "null"] },
          unitPrice: { type: ["number", "null"] },
          amount: { type: ["number", "null"] },
          currency: { type: ["string", "null"] },
          customerName: { type: ["string", "null"] },
          personMention: { type: ["string", "null"] },
          paymentMethod: { type: "string", enum: ["cash", "momo", "bank", "unknown"] },
          adjustment: { type: ["string", "null"], enum: [...ADJUSTMENTS, null] },
          costSkipped: { type: "boolean" },
        },
      },
    },
    questions: {
      type: "array",
      items: {
        type: "object", additionalProperties: false, required: ["action", "text"],
        properties: { action: { type: ["integer", "null"] }, text: { type: "string" } },
      },
    },
  },
} as const;

// ─── Reviewed output ──────────────────────────────────────────────────────────

export type QuestionField = "amount" | "cost" | "quantity" | "unit" | "product" | "person" | "currency" | "meaning" | "stock";

export interface ReviewQuestion {
  /** Index into `actions`, or null for the whole message. */
  action: number | null;
  field: QuestionField;
  text: string;
  choices?: string[];
}

export interface ReviewedAction {
  type: TransactionType;
  sourceText: string;
  quantity: number | null;
  unit: string | null;
  /** Product as written, e.g. "gari". */
  productName: string | null;
  /** Inventory key that keeps units apart, e.g. "gari (kg)". */
  inventoryName: string | null;
  unitPrice: number | null;
  /** Total money in GHS (unit price × quantity when a unit price was given). */
  amount: number | null;
  customerName: string | null;
  paymentMethod: PaymentMethodValue;
  adjustmentReason: (typeof ADJUSTMENTS)[number] | null;
  /** Stock received and the owner chose not to give its cost. */
  costSkipped: boolean;
}
type PaymentMethodValue = "cash" | "momo" | "bank" | "unknown";

export interface EntryReview {
  text: string;
  actions: ReviewedAction[];
  questions: ReviewQuestion[];
  /** Words in the message that are not business activity (e.g. a greeting). */
  ignored: string[];
  ready: boolean;
}

// ─── Small helpers (formatting and matching only, no intent detection) ───────

const CONNECTORS = new Set([
  "and", "then", "also", "plus", "but", "so", "after", "afterwards", "later", "again", "n", "&", "as", "well", "too",
  "today", "now", "this", "morning", "afternoon", "evening", "please", "ok", "okay",
  "to", "the", "into", "in", "our", "shop", "store", "inventory", "stock",
]);

/**
 * Goods normally sold by measure. A bare count of these ("234 gari") needs a
 * stated unit; this list only ever triggers a question, never a value.
 */
const MEASURED_GOODS = /\b(?:gari|rice|oil|sugar|flour|salt|beans|maize|corn|cement|sand|fuel|petrol|diesel|kerosene|water|milk|palm\s*oil|groundnuts?|cassava|yam|fish|meat|charcoal|tomatoes|pepper|onions?|kenkey|banku|shito|wheat|millet|sorghum)\b/i;

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60,
  seventy: 70, eighty: 80, ninety: 90, hundred: 100, a: 1, an: 1,
};

const CEDI = /(?:^|[^a-z])(?:gh\s*₵|ghs|gh¢|ghc|gh|₵|¢|cedis?)\s*$/i;
const FOREIGN = /[$€£₦]|\b(?:usd|us\s*dollars?|dollars?|eur|euros?|gbp|pounds?\s*sterling|ngn|naira|cfa|xof|fcfa)\b/i;
const GHS_WORDS = /gh\s*₵|\bghs\b|gh¢|\bghc\b|₵|\bcedis?\b|\bgh\s*\d/i;

const UNIT_ALIASES: Record<string, string> = {
  kg: "kg", kgs: "kg", kilo: "kg", kilos: "kg", kilogram: "kg", kilograms: "kg",
  g: "g", gram: "g", grams: "g",
  l: "litres", litre: "litres", litres: "litres", liter: "litres", liters: "litres", ltr: "litres", ltrs: "litres",
  piece: "pieces", pieces: "pieces", pc: "pieces", pcs: "pieces", unit: "pieces", units: "pieces",
  item: "pieces", items: "pieces",
  bag: "bags", bags: "bags", bg: "bags", bgs: "bags", sack: "sacks", sacks: "sacks", bottle: "bottles", bottles: "bottles",
  carton: "cartons", cartons: "cartons", box: "boxes", boxes: "boxes", pack: "packs", packs: "packs",
  crate: "crates", crates: "crates", tin: "tins", tins: "tins", bar: "bars", bars: "bars",
  gallon: "gallons", gallons: "gallons", olonka: "olonka", olonkas: "olonka", bucket: "buckets", buckets: "buckets",
  bowl: "bowls", bowls: "bowls", dozen: "dozens", dozens: "dozens", roll: "rolls", rolls: "rolls",
  sachet: "sachets", sachets: "sachets", plate: "plates", plates: "plates", tuber: "tubers", tubers: "tubers",
  bunch: "bunches", bunches: "bunches", yard: "yards", yards: "yards", metre: "metres", metres: "metres",
};

/** Canonical form of a stated unit. Unknown units are kept, lower-cased. */
export function canonicalUnit(unit: string): string {
  const u = unit.trim().toLowerCase().replace(/\.$/, "");
  return UNIT_ALIASES[u] ?? u;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const fold = (s: string) => s.toLowerCase().replace(/[’']/g, "'");

interface NumberToken { value: number; index: number; end: number }

/** Every number written in the text, in digits or simple words. */
export function numbersIn(text: string): NumberToken[] {
  const tokens: NumberToken[] = [];
  const digits = /\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g;
  for (const m of text.matchAll(digits)) {
    tokens.push({ value: Number(m[0].replace(/,/g, "")), index: m.index!, end: m.index! + m[0].length });
  }
  const words = /\b[a-z]+\b/gi;
  for (const m of text.matchAll(words)) {
    const w = m[0].toLowerCase();
    if (w === "a" || w === "an") continue; // only counts with an explicit number word
    if (w in NUMBER_WORDS) tokens.push({ value: NUMBER_WORDS[w], index: m.index!, end: m.index! + m[0].length });
  }
  return tokens.sort((a, b) => a.index - b.index);
}

const same = (a: number, b: number) => Math.abs(a - b) < 0.005;

/** True when the number at this position is marked as money in the text. */
function isMoneyToken(text: string, t: NumberToken): boolean {
  const before = text.slice(Math.max(0, t.index - 12), t.index).toLowerCase();
  const after = text.slice(t.end, t.end + 10).toLowerCase();
  return CEDI.test(before) || /^\s*(?:cedis?|ghs|gh₵|ghc|₵|¢|p\b|pesewas?)/.test(after)
    || /\b(?:for|at|cost|costs|price|paid|pay|worth|total|of|is|was|each\s+at)\s*$/.test(before);
}

function textMentions(haystack: string, needle: string): boolean {
  const h = fold(haystack);
  const n = fold(needle).trim();
  if (!n) return false;
  const variants = new Set([n, n.replace(/s$/, ""), `${n}s`, n.replace(/es$/, "")]);
  return [...variants].some((v) => v && new RegExp(`(?:^|[^a-z])${escape(v)}(?:$|[^a-z])`, "i").test(h));
}

function unitMentioned(source: string, unit: string): boolean {
  const canonical = canonicalUnit(unit);
  const spellings = Object.entries(UNIT_ALIASES).filter(([, c]) => c === canonical).map(([k]) => k);
  return [unit, canonical, ...spellings].some((u) => new RegExp(`(?:^|[\\s\\d(])${escape(u.toLowerCase())}(?:$|[^a-z])`, "i").test(source.toLowerCase()));
}

/** Inventory name that keeps measurement units apart; count units keep the plain name. */
export function inventoryName(productName: string | null, unit: string | null, quantity: number | null): string | null {
  if (!productName) return null;
  let base = productName.trim().replace(/\s+/g, " ").toLowerCase();
  base = base.replace(/\s*\([^)]*\)\s*$/, "");
  if (quantity === null || !unit) return base;
  const u = canonicalUnit(unit);
  return u === "pieces" ? base : `${base} (${u})`;
}

const needsMoney = (t: TransactionType) => t !== "stock_purchase" && t !== "stock_adjustment";
const needsPerson = (t: TransactionType) => ["debt", "repayment", "borrow_in", "borrow_out", "loan_repay_out", "loan_collect_in", "credit_purchase", "supplier_payment"].includes(t);
const isSupplier = (t: TransactionType) => t === "credit_purchase" || t === "supplier_payment";
/** The owner's own words for "I don't know the cost" in an answer line. */
const SKIP_WORDS = /\b(?:skip|don'?t know|do not know|dunno|no idea|not sure|unknown|later|no cost|free|gift|i no know)\b/i;
const MOMO_WORDS = /\b(?:momo|mmo|mobile\s*money|mtn|telecel|vodafone|airteltigo|at\s*money|e-?cash)\b/i;
const BANK_WORDS = /\b(?:bank|bnk|transfer|card|pos|cheque|check)\b/i;
const label = (a: { productName: string | null; customerName: string | null; sourceText: string }) =>
  a.productName ?? a.customerName ?? `"${a.sourceText}"`;

// ─── Clause accounting ───────────────────────────────────────────────────────

interface Located { text: string; role: EntryPlan["clauses"][number]["role"]; start: number; end: number; line: number }

function locateClauses(text: string, plan: EntryPlan): { located: Located[]; leftovers: string[] } {
  const lower = fold(text);
  const located: Located[] = [];
  let cursor = 0;
  for (const c of plan.clauses) {
    const needle = fold(c.text).trim();
    const at = lower.indexOf(needle, cursor);
    if (!needle || at < 0) {
      throw new ReviewMismatch("The review did not match your message. Please try again.");
    }
    located.push({ text: text.slice(at, at + needle.length), role: c.role, start: at, end: at + needle.length, line: text.slice(0, at).split("\n").length - 1 });
    cursor = at + needle.length;
  }
  // Whatever the clauses did not cover must be connective words or punctuation.
  const leftovers: string[] = [];
  let pos = 0;
  for (const span of [...located, { start: text.length, end: text.length } as Located]) {
    const gap = text.slice(pos, span.start);
    const words = gap.toLowerCase().match(/[\p{L}\p{N}₵$€£₦]+/gu) ?? [];
    const meaningful = words.filter((w) => !CONNECTORS.has(w) && !/^(?:i|we|my|me)$/.test(w));
    if (meaningful.length) leftovers.push(gap.trim().replace(/^[,;.\s]+|[,;.\s]+$/g, ""));
    pos = Math.max(pos, span.end);
  }
  return { located, leftovers };
}

export class ReviewMismatch extends Error {}

// ─── Review ──────────────────────────────────────────────────────────────────

/**
 * Check a proposed plan against the text it came from. Never throws for an
 * incomplete plan — it returns questions. Throws ReviewMismatch only when
 * the proposal does not correspond to the text at all.
 */
export interface ReviewOptions { quick?: boolean; context?: EntryBusinessContext }
export function reviewPlan(text: string, plan: EntryPlan, options: ReviewOptions = {}): EntryReview {
  const questions: ReviewQuestion[] = [];
  const ask = (action: number | null, field: QuestionField, q: string, choices?: string[]) => {
    if (!questions.some((x) => x.text === q)) questions.push({ action, field, text: q, ...(choices?.length ? { choices } : {}) });
  };

  if (plan.kind !== "record") {
    return { text, actions: [], questions: [{ action: null, field: "meaning", text: "Tell me a sale, expense, stock change, debt or loan to record." }], ignored: [], ready: false };
  }
  const { located, leftovers } = locateClauses(text, plan);
  for (const left of leftovers) ask(null, "meaning", `I didn't follow "${left.slice(0, 60)}". What should happen with it?`);

  const used = new Set<number>();
  const actions: ReviewedAction[] = [];

  plan.actions.forEach((a, index) => {
    for (const c of a.clauses) {
      if (c >= located.length) throw new ReviewMismatch("The review did not match your message. Please try again.");
      if (located[c].role === "not_business") throw new ReviewMismatch("The review did not match your message. Please try again.");
      used.add(c);
    }
    const parts = [...new Set(a.clauses)].sort((x, y) => x - y).map((c) => located[c]);
    const sourceText = parts.map((p) => p.text.trim()).join(" · ");
    const sources = parts.map((p) => p.text);
    const tokens = sources.flatMap((s) => numbersIn(s).map((t) => ({ ...t, source: s })));
    const available = (v: number) => tokens.filter((t) => same(t.value, v)).length;

    let quantity = a.quantity;
    // Stock adjustments never move money, whatever was proposed.
    let unitPrice = a.type === "stock_adjustment" ? null : a.unitPrice;
    let amount = a.type === "stock_adjustment" ? null : a.amount;
    let unit = a.unit ? canonicalUnit(a.unit) : null;
    let product = a.productName?.trim() || null;
    let person = a.customerName?.trim() || null;
    const productEvidence = a.productMention && sources.some((s) => textMentions(s, a.productMention!)) ? a.productMention : product;
    const personEvidence = a.personMention && sources.some((s) => textMentions(s, a.personMention!)) ? a.personMention : person;
    const productWritten = !!productEvidence && sources.some((s) => textMentions(s, productEvidence));
    const personWritten = !!personEvidence && sources.some((s) => textMentions(s, personEvidence));
    const spellingSupported = options.quick && productWritten && !!product && similarName(productEvidence!, product);
    let candidates = options.quick && productWritten
      ? (options.context?.products ?? []).filter((p) => product && similarName(baseProductName(p.name), product) && similarName(baseProductName(p.name), productEvidence!)) : [];
    const exactProducts = candidates.filter((p) => baseProductName(p.name).toLowerCase() === product?.toLowerCase());
    if (exactProducts.length) candidates = exactProducts;
    if (unit) candidates = candidates.filter((p) => p.unit ? canonicalUnit(p.unit) === unit : unit === "pieces");
    const known = candidates.length === 1 ? candidates[0] : null;
    if (known) {
      product = baseProductName(known.name);
      if (quantity !== null && !unit) unit = known.unit ? canonicalUnit(known.unit) : null;
    }
    if (options.quick && personWritten && person) {
      const people = (options.context?.people ?? []).filter((p) => similarName(p, personEvidence!) && similarName(p, person!));
      const exactPeople = people.filter((p) => p.toLowerCase() === person!.toLowerCase());
      if (exactPeople.length === 1) person = exactPeople[0];
      else if (people.length === 1) person = people[0];
    }
    const cataloguePrice = options.quick && known && (a.type === "sale" || a.type === "debt") && quantity !== null && amount === null
      && known.sellingPrice !== null && (!unitPrice || same(unitPrice, known.sellingPrice))
      && !tokens.some((t) => unitPrice !== null && same(t.value, unitPrice));
    if (cataloguePrice) unitPrice = known!.sellingPrice;
    const display = { productName: product, customerName: person, sourceText };

    // 1. Every number must be written in this action's own words.
    for (const [field, value] of [["quantity", quantity], ["unitPrice", unitPrice], ["amount", amount]] as const) {
      if (value === null || available(value) > 0) continue;
      if (field === "unitPrice" && cataloguePrice) continue;
      // A total may be derived from a stated unit price and quantity.
      if (field === "amount" && quantity !== null && unitPrice !== null && same(value, unitPrice * quantity)) continue;
      if (field === "quantity") { quantity = null; ask(index, "quantity", `How many ${product ?? "items"} was that? Please use digits.`); }
      else if (field === "unitPrice") unitPrice = null;
      else { amount = null; }
    }

    // 2. One written number cannot be both a count and money.
    const uses = new Map<number, number>();
    const amountWritten = amount !== null && available(amount) > 0;
    for (const v of [quantity, cataloguePrice ? null : unitPrice, amountWritten ? amount : null]) {
      if (v !== null) uses.set(v, (uses.get(v) ?? 0) + 1);
    }
    for (const [v, n] of uses) {
      if (n > available(v)) {
        if (amount !== null && same(amount, v)) amount = null;
        if (unitPrice !== null && same(unitPrice, v)) unitPrice = null;
        ask(index, "amount", `Is ${v} the number of ${product ?? "items"} or the money? What was the total in GH₵?`);
      }
    }

    // 3. A number written directly before the item or a unit ("sold 34
    //    soap", "add 45 oil", "3 bags") is a count, never money.
    if (amount !== null) {
      const itemName = options.quick ? productEvidence ?? product : product;
      const item = itemName ? fold(itemName).replace(/\s*\([^)]*\)$/, "").split(" ")[0].replace(/s$/, "") : null;
      const countBefore = tokens.filter((t) => {
        if (!same(t.value, amount!) || isMoneyToken(t.source, t)) return false;
        const next = fold(t.source.slice(t.end)).match(/^\s*([a-z]+)/)?.[1] ?? "";
        return (!!item && next.replace(/s$/, "").startsWith(item)) || next in UNIT_ALIASES;
      });
      const written = tokens.filter((t) => same(t.value, amount!)).length;
      if (countBefore.length && countBefore.length >= written && !(quantity !== null && unitPrice !== null)) {
        amount = null;
        ask(index, "amount", `Is ${countBefore[0].value} the number of ${product ?? "items"}? What was the total money, if any?`);
      }
    }

    // 4. Money is GHS only; foreign currency is never relabelled.
    const currency = a.currency?.trim().toLowerCase() ?? null;
    const foreignStated = sources.some((s) => FOREIGN.test(s) && !GHS_WORDS.test(s));
    if (foreignStated || (currency && !/^(?:ghs|gh₵|ghc|gh¢|₵|cedis?|ghana\s*cedis?)$/.test(currency))) {
      amount = null; unitPrice = null;
      ask(index, "currency", `What is the amount for ${label(display)} in GH₵? I record cedis only.`);
    }

    // 5. Totals from unit prices are calculated here, not by the model.
    if (unitPrice !== null && quantity !== null) {
      const total = Math.round(unitPrice * quantity * 100) / 100;
      if (amount !== null && !same(amount, total)) {
        ask(index, "amount", `${quantity} × GH₵${unitPrice} is GH₵${total}, but GH₵${amount} was also mentioned. What was the total?`);
        amount = null;
      } else amount = total;
    } else if (unitPrice !== null && quantity === null && amount === null) {
      ask(index, "quantity", `How many ${product ?? "items"} at GH₵${unitPrice} each?`);
    }

    // 6. Units must be stated, never assumed from the product. The one
    //    reading allowed without a unit word is a count written directly
    //    before the item ("34 soap" = 34 pieces of soap), and never for goods
    //    sold by measure.
    if (quantity !== null) {
      if (unit && !sources.some((s) => unitMentioned(s, unit!)) && !(known?.unit && canonicalUnit(known.unit) === unit)) {
        const countOfItem = unit === "pieces" && !!product && !MEASURED_GOODS.test(product)
          && tokens.some((t) => same(t.value, quantity!) && new RegExp(`^\\s+(?:[a-z]+\\s+)?${escape(fold(product).replace(/s$/, ""))}`, "i").test(fold(t.source.slice(t.end))));
        if (!countOfItem) unit = null;
      }
      if (!unit && (!options.quick || candidates.length > 1)) ask(index, "unit", options.quick
        ? `${product}: ${[...new Set(candidates.map((p) => p.unit ?? "your usual count"))].join(" or ")}?`
        : `What unit is the ${quantity} ${product ?? ""} in — pieces, bags, kg, litres…?`.replace(/\s+in —/, " in —"), options.quick ? [...new Set(candidates.map((p) => p.unit ?? "your usual count"))] : undefined);
    }

    // 7. Names must come from the message.
    if (product && !sources.some((s) => textMentions(s, product)) && !spellingSupported && !known) {
      ask(index, "product", `Which product is "${sourceText}" about?`);
    }
    if (quantity !== null && !product) ask(index, "product", `Which product are the ${quantity} for?`);
    if (needsPerson(a.type)) {
      if (!person || (!sources.some((s) => textMentions(s, person)) && !(options.quick && personWritten && similarName(personEvidence!, person)))) {
        ask(index, "person", isSupplier(a.type) ? `Which supplier is "${sourceText}" with?` : `Who is the person for "${sourceText}"?`);
      }
    }

    // 7b. Stock adjustments need a product, a count and a reason; no money.
    const adjustment = a.type === "stock_adjustment" ? a.adjustment : null;
    if (a.type === "stock_adjustment") {
      amount = null; unitPrice = null;
      if (!adjustment) ask(index, "meaning", `Was the ${product ?? "stock"} damaged, expired, used, missing, found — or is ${quantity ?? "this"} your new count?`);
      if (quantity === null) ask(index, "quantity", `How many ${product ?? "items"}?`);
    }
    if (quantity === 0 && adjustment !== "counted") {
      quantity = null;
      ask(index, "quantity", `How many ${product ?? "items"} was that?`);
    }

    // 7c. Payment method must be written (momo, bank); otherwise it is cash.
    let paymentMethod = a.paymentMethod;
    if (paymentMethod === "momo" && !sources.some((s) => MOMO_WORDS.test(s))) paymentMethod = "unknown";
    if (paymentMethod === "bank" && !sources.some((s) => BANK_WORDS.test(s))) paymentMethod = "unknown";
    if (paymentMethod === "cash" && !sources.some((s) => /\bcash\b/i.test(s))) paymentMethod = "unknown";

    // 8. Required money.
    if (needsMoney(a.type) && amount === null && !questions.some((q) => q.action === index && (q.field === "amount" || q.field === "currency"))) {
      ask(index, "amount", options.quick ? `How much ${a.type === "sale" || a.type === "debt" ? `for ${quantity ?? "the"} ${product ?? "items"}` : `was that ${a.type === "repayment" ? "payment" : "amount"}`} in cedis?` : a.type === "sale"
        ? `What was the total sale value for ${label(display)} in GH₵?`
        : `How much money was "${sourceText}" in GH₵?`);
    }
    if (a.type === "stock_purchase" && quantity === null && amount === null && !questions.some((q) => q.action === index)) {
      ask(index, "quantity", `How much ${product ?? "stock"} came in, and in what unit?`);
    }
    // Stock received: ask the cost so profit can be worked out; the owner may skip.
    // A skip only counts when the owner's own answer says so.
    const costSkipped = a.type === "stock_purchase" && amount === null && (options.quick
      || (a.costSkipped && parts.some((p) => p.line > 0 && SKIP_WORDS.test(p.text))));
    if (a.type === "stock_purchase" && amount === null && quantity !== null && !costSkipped
      && !questions.some((q) => q.action === index && (q.field === "amount" || q.field === "currency"))) {
      ask(index, "cost", `What did the ${quantity}${unit && unit !== "pieces" ? ` ${unit}` : ""} ${product ?? "stock"} cost in total? Say "skip" if you don't know — profit will show as incomplete.`);
    }

    // 9. "Change" can be change owed from a sale, a payment, or a loan.
    //    Only an answer to a question (a later line) may settle it.
    if (sources.some((s) => /\bchange\b/i.test(s)) && parts.every((p) => p.line === 0)) {
      ask(index, "meaning", `What is the "change" in "${sourceText}" — change you still owe from a sale, money you paid out, or a loan?`);
    }

    actions.push({
      type: a.type, sourceText, quantity, unit, productName: product,
      inventoryName: inventoryName(product, unit, quantity),
      unitPrice, amount, customerName: person, paymentMethod,
      adjustmentReason: adjustment, costSkipped,
    });
  });

  // Every clause must lead somewhere.
  located.forEach((c, i) => {
    if (c.role === "unclear" && !plan.questions.length) ask(null, "meaning", `What should I record for "${c.text.trim()}"?`);
    if ((c.role === "action" || c.role === "detail") && !used.has(i)) {
      ask(null, "meaning", `"${c.text.trim()}" was not turned into an entry. What should be recorded for it?`);
    }
  });
  for (const q of plan.questions) {
    const target = q.action !== null && q.action < actions.length ? q.action : null;
    ask(target, "meaning", q.text);
  }
  if (!actions.length && !questions.length) ask(null, "meaning", "What sale, expense, stock change, debt or loan should I record?");

  return {
    text,
    actions,
    questions: questions.slice(0, MAX_ENTRY_ACTIONS),
    ignored: located.filter((c) => c.role === "not_business").map((c) => c.text.trim()),
    ready: questions.length === 0 && actions.length > 0,
  };
}

/** Convert a complete review into ledger actions. */
export function toLedgerActions(review: EntryReview): LedgerAction[] {
  if (!review.ready) throw new Error("This entry still has unanswered questions.");
  return review.actions.map((a) => ({
    type: a.type,
    sourceText: a.sourceText,
    amount: a.amount ?? 0,
    quantity: a.quantity,
    unit: a.unit,
    productName: a.inventoryName,
    customerName: a.customerName,
    paymentMethod: a.paymentMethod,
    adjustmentReason: a.adjustmentReason,
  }));
}

/** Join an original message and the owner's answers into one draft text. */
export function draftText(original: string, answers: string[]): string {
  return [original.trim(), ...answers.map((a) => a.trim()).filter(Boolean)].join("\n");
}
