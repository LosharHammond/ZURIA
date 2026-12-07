import Groq from "groq-sdk";
import { groqGenerate } from "@/lib/ai/groq";
import { getActiveProvider, getGovernedProvider, isAIProviderAvailable } from "@/lib/intelligence/ai-provider";

const mockCreate = jest.fn();
const mockWarn = jest.fn();
jest.mock("groq-sdk", () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => ({
    chat: { completions: { create: (...args: unknown[]) => mockCreate(...args) } },
  })),
}));
jest.mock("@/lib/observability/logger", () => ({
  createLogger: () => ({ warn: (...args: unknown[]) => mockWarn(...args) }),
}));

const request = {
  businessContext: "Ama, free plan, provision store",
  conversationHistory: "User: Who owes me? / ZURIA: Kofi owes GH₵36.",
  currentMessage: "Kofi paid 20",
  financialContext: "Recorded repayment: GH₵20. Remaining debt: GH₵16.",
};
const completion = {
  choices: [{ message: { content: " Kofi now owes GH₵16. " } }],
  usage: { prompt_tokens: 200, completion_tokens: 25 },
};
const originalEnv = { ...process.env };

beforeEach(() => {
  jest.clearAllMocks();
  process.env = { ...originalEnv, GROQ_API_KEY: "test-only-groq-key" };
  delete process.env.GROQ_FAST_MODEL;
  delete process.env.GROQ_ADVANCED_MODEL;
  mockCreate.mockReset().mockResolvedValue(completion);
});
afterAll(() => { process.env = originalEnv; });

test("both messaging entry points use Groq, including free-plan users", async () => {
  process.env.OPENAI_API_KEY = "test-only-unused-key";
  expect(getActiveProvider().name).toBe("groq");
  expect(await getGovernedProvider("owner", "free")).toBe(getActiveProvider());
  expect(isAIProviderAvailable()).toBe(true);
  expect(await getActiveProvider().generate(request)).toBe("Kofi now owes GH₵16.");
  const [body] = mockCreate.mock.calls[0];
  expect(body.model).toBe("openai/gpt-oss-20b");
  expect(body.include_reasoning).toBe(false);
  expect(body.reasoning_effort).toBe("low");
  expect(body.max_completion_tokens).toBeGreaterThanOrEqual(1024);
  expect(body.messages[1].content).toContain(request.financialContext);
  expect(body.messages[1].content).toContain(request.conversationHistory);
  expect(body.messages[1].content).toContain(request.currentMessage);
  expect(Groq).toHaveBeenCalledWith(expect.objectContaining({ maxRetries: 0 }));
});

test("missing Groq credentials never activate an alternate provider", async () => {
  delete process.env.GROQ_API_KEY;
  process.env.OPENAI_API_KEY = "test-only-unused-key";
  expect(isAIProviderAvailable()).toBe(false);
  expect(getActiveProvider().name).toBe("groq");
  expect(await getActiveProvider().generate(request)).toBeNull();
  expect(mockCreate).not.toHaveBeenCalled();
});

test.each(["fast", "advanced"] as const)("supports a configured %s model", async (model) => {
  process.env[model === "fast" ? "GROQ_FAST_MODEL" : "GROQ_ADVANCED_MODEL"] = "custom-model";
  await groqGenerate("hello", { model, maxTokens: 220 });
  expect(mockCreate.mock.calls[0][0]).toMatchObject({ model: "custom-model", max_completion_tokens: 220 });
  expect(mockCreate.mock.calls[0][0]).not.toHaveProperty("reasoning_effort");
});

test("advanced tier uses the current Groq-hosted default", async () => {
  await groqGenerate("explain", { model: "advanced" });
  expect(mockCreate.mock.calls[0][0].model).toBe("openai/gpt-oss-120b");
});

test.each([400, 401, 403, 404, 429])("status %s returns safely without retrying or logging raw errors", async (status) => {
  mockCreate.mockRejectedValue({ status, message: "private prompt or credential" });
  expect(await getActiveProvider().generate(request)).toBeNull();
  expect(mockCreate).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(mockWarn.mock.calls)).not.toContain("private prompt or credential");
});

test("a transient server failure retries and recovers", async () => {
  mockCreate.mockRejectedValueOnce({ status: 503 });
  expect(await getActiveProvider().generate(request)).toBe("Kofi now owes GH₵16.");
  expect(mockCreate).toHaveBeenCalledTimes(2);
});

test("empty completions are bounded and return the handler fallback signal", async () => {
  mockCreate.mockResolvedValue({ choices: [{ message: { content: "   " } }] });
  expect(await getActiveProvider().generate(request)).toBeNull();
  expect(mockCreate).toHaveBeenCalledTimes(3);
});
