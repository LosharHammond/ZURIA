// Explicit opt-in: never writes Firestore, calls a webhook, or sends a message.
// Run via scripts/release-build.mjs with ZURIA_GROQ_SMOKE=1 in a preview build.
jest.mock("@/lib/observability/logger", () => ({ createLogger: () => ({ warn: (message: string, data: unknown) => console.warn(message, data), info: jest.fn(), error: jest.fn() }) }));
jest.mock("@/lib/ai/cost-governance", () => ({ recordAIUsage: async () => {}, estimateCost: () => 0 }));
import { groqStructured } from "@/lib/ai/groq";
import { INTERPRET_SYSTEM_PROMPT } from "@/lib/transactions/interpret-entry";
import { interpretMessage } from "@/lib/transactions/interpret-entry";
import { planJsonSchema, planSchema, reviewPlan, toLedgerActions } from "@/lib/transactions/entry-plan";

export const HARD_ENTRY = "Today I bought 12 bags of gari at GH₵240 each, paid cash. Sold 2 bags to Ama at GH₵300 each; she paid GH₵300 by MoMo and owes the rest. Later Ama paid another GH₵100 toward that same debt. Received 45 bottles of oil on credit from Kofi at GH₵18 each, then sold 4 at GH₵25 each for cash. Paid ECG GH₵50, borrowed GH₵1,000 from Absa and repaid GH₵200. Took GH₵80 for myself. Two oil bottles broke. Gave Gloria GH₵32 change.";

const quick = process.env.ZURIA_GROQ_SMOKE === "quick";
(quick ? it.skip : it)("reads the complete complex example with the real Groq API, without saving", async () => {
  expect(process.env.GROQ_API_KEY).toBeTruthy();
  const result = await groqStructured(`Message:\n${HARD_ENTRY}`, {
    model: "advanced", systemPrompt: INTERPRET_SYSTEM_PROMPT,
    schemaName: "zuria_entry_plan", schema: planJsonSchema,
    maxTokens: 5000, deadlineMs: 18000, timeoutMs: 16000, maxAttempts: 1,
  });
  console.info("Live Groq metadata", result.ok ? { ok: true, inputTokens: result.inputTokens, outputTokens: result.outputTokens } : result);
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  const parsed = planSchema.safeParse(result.json);
  if (!parsed.success) console.info("Live schema issues", parsed.error.issues.map((i) => ({ path: i.path, code: i.code })));
  expect(parsed.success).toBe(true);
  if (!parsed.success) return;
  const review = reviewPlan(HARD_ENTRY, parsed.data);
  console.info("Live review metadata", { actions: review.actions.length, ready: review.ready, questions: review.questions });
  expect(review.actions.length).toBeGreaterThanOrEqual(9);
  expect(review.ready).toBe(false);
  expect(review.questions.some((q) => /Gloria|change/i.test(q.text))).toBe(true);
}, 25000);

(quick ? it : it.skip)("understands quick typos and fills known facts without a question or ledger write", async () => {
  const result = await interpretMessage({ text: "slod 3 saop mmo recivd 12 garii amma paid me 20", quick: true,
    context: { products: [{ name: "soap", unit: "pieces", sellingPrice: 5 }, { name: "gari (bags)", unit: "bags", sellingPrice: null }], people: ["Ama"] },
  }, 18000);
  console.info("Live quick interpretation", JSON.stringify(result.ok
    ? { ok: true, actions: result.review?.actions, questions: result.review?.questions, ready: result.review?.ready } : result));
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.review?.ready).toBe(true);
  expect(result.review?.actions.map((a) => a.type)).toEqual(["sale", "stock_purchase", "repayment"]);
  expect(toLedgerActions(result.review!).map((a) => a.amount)).toEqual([15, 0, 20]);
  expect(result.review!.actions[0].paymentMethod).toBe("momo");
  expect(result.review!.actions[1]).toMatchObject({ quantity: 12, unit: "bags" });
  expect(result.review!.actions[2].customerName).toBe("Ama");
}, 25000);
