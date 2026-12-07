import { z } from "zod";
import { TRANSACTION_TYPE_LABELS } from "@/types/domain";
import type { TransactionType } from "@/types/domain";

const positive = z.number().finite().positive().max(1_000_000_000);
export const entryActionSchema = z.object({
  type: z.custom<TransactionType>((v) => typeof v === "string" && Object.hasOwn(TRANSACTION_TYPE_LABELS, v)),
  sourceText: z.string().trim().min(1).max(500),
  amount: positive.nullable(),
  quantity: positive.nullable(),
  unit: z.string().trim().min(1).max(40).nullable(),
  productName: z.string().trim().min(1).max(120).nullable(),
  customerName: z.string().trim().min(1).max(120).nullable(),
  paymentMethod: z.enum(["cash", "momo", "bank", "unknown"]),
}).strict();
export const entryPlanSchema = z.object({
  actions: z.array(entryActionSchema).max(10),
  questions: z.array(z.string().trim().min(1).max(240)).max(10),
}).strict();
export type EntryAction = z.infer<typeof entryActionSchema>;
export type EntryPlan = z.infer<typeof entryPlanSchema>;

/** Validate model output again before any financial write. */
export function entryQuestions(text: string, plan: EntryPlan): string[] {
  const questions = [...plan.questions];
  if (!plan.actions.length) questions.push("Please describe the sale, expense or stock change to record.");
  const splitActions = (value: string) => value.split(/(?:,\s*|\b(?:and|then|also|plus)\s+)(?=(?:i\s+)?(?:received|receive|sold|sell|add|added|bought|buy|paid|pay|spent|spend|gave|give|borrowed|lent|withdrew)\b)/i);
  if (splitActions(text).length > plan.actions.length) questions.push("Some actions were missing from this review. Please separate them and review again.");
  const sources = new Set<string>();
  for (const action of plan.actions) {
    if (!text.toLowerCase().includes(action.sourceText.toLowerCase())) {
      throw new Error("The reviewed action does not match your message. Please review again.");
    }
    const source = action.sourceText.toLowerCase();
    if (splitActions(source).length > 1) questions.push("Each stock change or sale needs its own reviewed entry. Please review again.");
    const numbers = (source.replace(/(?<=\d),(?=\d)/g, "").match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
    if (action.quantity !== null && !numbers.includes(action.quantity)) questions.push(`Please confirm the quantity of ${action.productName ?? "this item"} using digits.`);
    if (action.amount !== null && !numbers.includes(action.amount) && !(action.quantity !== null && /\b(?:each|per|at)\b/.test(source) && numbers.some((n) => Math.abs(n * action.quantity! - action.amount!) < 0.005))) questions.push("Please state the total money amount in digits.");
    if (sources.has(source)) throw new Error("The same action was included twice. Please review again.");
    sources.add(source);
    const item = action.productName ?? "this entry";
    if (/[$€£₦]|\b(?:usd|dollars?|eur|euros?|gbp|pounds?|ngn|naira)\b/i.test(source) && !/ghs|gh₵|₵|cedis?/i.test(source)) questions.push("Please give the money amount in GH₵ before saving.");
    if (action.type === "stock_purchase" && /^(?:(?:i|we)\s+have\b|set\b|opening\s+stock\b)/i.test(source.trim())) questions.push("Is this stock being added, or an existing stock count? Please state the quantity to add.");
    if (action.quantity !== null && action.unit) {
      const unit = action.unit.toLowerCase().trim();
      const groups = [["kg", "kgs", "kilogram", "kilograms"], ["g", "gram", "grams"], ["l", "litre", "litres", "liter", "liters"], ["pieces", "piece", "pc", "pcs", "unit", "units", "item", "items", "bar", "bars"]];
      const variants = groups.find((group) => group.includes(unit)) ?? [unit, unit.replace(/s$/, ""), `${unit}s`];
      const countUnit = groups[3].includes(unit);
      const bulk = /\b(?:gari|oil|rice|flour|sugar|water|fuel|petrol|diesel|cement)\b/i.test(item);
      const unitStated = variants.some((v) => new RegExp(`(?:^|[\\s\\d])${v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:\\b|$)`, "i").test(source));
      if ((!countUnit || bulk) && !unitStated) questions.push(`Please state the unit for ${item} in your message; it cannot be guessed.`);
    }

    // A number before a named product is a count, regardless of its size.
    // Never let "sold 34 soap" become GH₵34 (the old guard stopped at 20).
    const countFirst = /\b(?:sold|sell|received|receive|add|added)\s+(\d+(?:\.\d+)?)\s+(?!cedis?\b|ghs\b)([a-z])/i.exec(source);
    if (countFirst && action.amount === Number(countFirst[1]) && !new RegExp(`(?:for|at|total|price|cost|ghs|gh₵|₵)\\s*${action.amount}(?![\\d.])|${action.amount}\\s*(?:cedis?|ghs|each)`, "i").test(source)) {
      questions.push(`Is ${countFirst[1]} the quantity of ${item}? What is the money amount, if any?`);
    }
    if (action.type === "stock_purchase") {
      if (action.quantity === null && action.amount === null) questions.push(`How much ${item} did you receive or buy?`);
    } else if (action.amount === null) {
      questions.push(`What was the total ${action.type === "sale" ? "sale value" : "money amount"} for ${item} in GH₵?`);
    }
    if (action.quantity !== null && !action.unit) questions.push(`What unit is the quantity of ${item} in (for example, pieces, kg or litres)?`);
    if (action.quantity !== null && !action.productName) questions.push("Which product does the quantity refer to?");
    if (["debt", "repayment", "borrow_in", "borrow_out", "loan_repay_out", "loan_collect_in"].includes(action.type) && !action.customerName) {
      questions.push("Who is the customer or person involved in the debt or loan?");
    }
  }
  return [...new Set(questions)].slice(0, 10);
}

/** Keep measurement units in separate inventory names; never add kg to bags. */
export function inventoryProductName(action: EntryAction): string | null {
  if (!action.productName) return null;
  const name = action.productName.trim().toLowerCase();
  if (action.quantity === null || !action.unit) return name;
  const rawUnit = action.unit.toLowerCase().trim();
  const aliases: Record<string, string> = {
    kilogram: "kg", kilograms: "kg", kgs: "kg", gram: "g", grams: "g",
    litre: "litres", liter: "litres", liters: "litres", l: "litres",
    piece: "pieces", pcs: "pieces", pc: "pieces", unit: "pieces", units: "pieces",
    item: "pieces", items: "pieces", bar: "pieces", bars: "pieces",
    bag: "bags", bottle: "bottles", carton: "cartons", pack: "packs",
  };
  const unit = aliases[rawUnit] ?? rawUnit;
  let base = name;
  for (const suffix of [rawUnit, unit]) {
    if (base.endsWith(` (${suffix})`)) base = base.slice(0, -(suffix.length + 3));
  }
  return unit === "pieces" ? base : `${base} (${unit})`;
}
