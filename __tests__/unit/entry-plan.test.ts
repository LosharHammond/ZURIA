import { entryPlanSchema, entryQuestions, type EntryAction } from "@/lib/transactions/entry-plan";
import { interpretEntry } from "@/lib/transactions/interpret-entry";
import { groqGenerate } from "@/lib/ai/groq";
jest.mock("@/lib/ai/groq", () => ({ groqGenerate: jest.fn() }));

const original = "I received 234 gari today, add 45 oil to the inventory then sold 34 soap";
export const action = (input: Partial<EntryAction>): EntryAction => ({
  type: "stock_purchase", amount: null, quantity: null, unit: null,
  productName: null, customerName: null, paymentMethod: "unknown", sourceText: "", ...input,
});
const actions = [
  action({ sourceText: "I received 234 gari today", quantity: 234, productName: "gari" }),
  action({ sourceText: "add 45 oil to the inventory", quantity: 45, productName: "oil" }),
  action({ sourceText: "sold 34 soap", type: "sale", quantity: 34, unit: "pieces", productName: "soap" }),
];
beforeEach(() => jest.clearAllMocks());

test("the reported sentence needs units and a soap price; quantities never become money", () => {
  const questions = entryQuestions(original, { actions, questions: [] });
  expect(actions.map((a) => a.amount)).toEqual([null, null, null]);
  expect(questions.join(" ")).toMatch(/unit.*gari/i);
  expect(questions.join(" ")).toMatch(/unit.*oil/i);
  expect(questions.join(" ")).toMatch(/sale value.*soap/i);
});
test("rejects a collapsed whole-message GH₵234 sale even if the model proposes it", () => {
  expect(entryQuestions(original, { actions: [action({ sourceText: original, type: "sale", amount: 234 })], questions: [] }).length).toBeGreaterThan(0);
});
test.each([5, 34, 234, 1000])("a %s quantity cannot masquerade as the sale amount", (quantity) => {
  const text = `sold ${quantity} soap`;
  expect(entryQuestions(text, { actions: [action({ sourceText: text, type: "sale", productName: "soap", amount: quantity })], questions: [] }).length).toBeGreaterThan(0);
});
test("a currency marker elsewhere does not turn the quantity into money", () => {
  const text = "sold 34 soap for GH₵69";
  expect(entryQuestions(text, { actions: [action({ sourceText: text, type: "sale", productName: "soap", amount: 34, quantity: 34 })], questions: [] }).length).toBeGreaterThan(0);
});
test("all complete actions may be reviewed without inventing a stock cost", () => {
  const text = "received 234 kg gari, add 45 litres oil then sold 34 soap for GH₵68";
  const complete = [
    action({ sourceText: "received 234 kg gari", quantity: 234, unit: "kg", productName: "gari (kg)" }),
    action({ sourceText: "add 45 litres oil", quantity: 45, unit: "litres", productName: "oil (litres)" }),
    action({ sourceText: "sold 34 soap for GH₵68", type: "sale", amount: 68, quantity: 34, unit: "pieces", productName: "soap" }),
  ];
  expect(entryQuestions(text, { actions: complete, questions: [] })).toEqual([]);
});
test.each(["sold soap 34", "sold 34 soap for 34 cedis"])("preserves explicit money: %s", (text) => {
  expect(entryQuestions(text, { actions: [action({ sourceText: text, type: "sale", productName: "soap", amount: 34 })], questions: [] })).toEqual([]);
});
test("rejects duplicate and fabricated action sources", () => {
  expect(() => entryQuestions(original, { actions: [actions[0], actions[0]], questions: [] })).toThrow(/twice/);
  expect(() => entryQuestions(original, { actions: [action({ sourceText: "sold rice for 500" })], questions: [] })).toThrow(/match/);
});
test.each([-1, Infinity, NaN, 0])("rejects invalid quantities: %s", (quantity) => {
  expect(() => entryPlanSchema.parse({ actions: [action({ quantity })], questions: [] })).toThrow();
});
test("review invokes Groq structured extraction without saving anything", async () => {
  (groqGenerate as jest.Mock).mockResolvedValue({ text: JSON.stringify({ actions, questions: [] }) });
  const plan = await interpretEntry(original);
  expect(plan.actions).toHaveLength(3);
  expect(plan.questions.length).toBeGreaterThan(0);
  expect(groqGenerate).toHaveBeenCalledWith(original, expect.objectContaining({ model: "advanced", jsonObject: true, maxAttempts: 1 }));
});
test("does not fall back to the old parser after a Groq outage", async () => {
  (groqGenerate as jest.Mock).mockResolvedValue(null);
  await expect(interpretEntry(original)).rejects.toThrow(/Nothing was saved/);
});

test("a model cannot invent kg or litres when the original message gives no units", () => {
  const invented = actions.map((a, i) => i < 2 ? { ...a, unit: i === 0 ? "kg" : "litres" } : a);
  expect(entryQuestions(original, { actions: invented, questions: [] }).filter((q) => q.includes("cannot be guessed"))).toHaveLength(2);
});
test("foreign money is not silently relabelled as Ghana cedis", () => {
  const text = "sold soap for 50 dollars";
  expect(entryQuestions(text, { actions: [action({ sourceText: text, type: "sale", amount: 50, productName: "soap" })], questions: [] }).join(" ")).toMatch(/GH₵/);
});
