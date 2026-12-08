/**
 * Groq client behaviour with the SDK mocked (no network): strict schema
 * requests, bounded retries and clear failures — never a fallback guess.
 */
const create = jest.fn();
jest.mock("groq-sdk", () => ({ __esModule: true, default: jest.fn().mockImplementation(() => ({ chat: { completions: { create } } })) }));
jest.mock("@/lib/observability/logger", () => ({ createLogger: () => ({ warn: jest.fn(), info: jest.fn(), error: jest.fn() }) }));
jest.mock("@/lib/ai/cost-governance", () => ({ recordAIUsage: async () => {}, estimateCost: () => 0 }));

import { groqStructured } from "@/lib/ai/groq";
import { interpretMessage, INTERPRET_SYSTEM_PROMPT } from "@/lib/transactions/interpret-entry";

const ok = (json: unknown) => ({ choices: [{ message: { content: JSON.stringify(json) } }], usage: { prompt_tokens: 10, completion_tokens: 5 } });
const opts = { model: "advanced" as const, systemPrompt: "s", schemaName: "x", schema: { type: "object" }, deadlineMs: 5_000 };

beforeEach(() => { create.mockReset(); process.env.GROQ_API_KEY = "test-key"; delete process.env.GROQ_ADVANCED_MODEL; });

it("requests strict JSON schema output from the configured Groq model", async () => {
  create.mockResolvedValue(ok({ a: 1 }));
  const r = await groqStructured("hi", opts);
  expect(r).toMatchObject({ ok: true, json: { a: 1 }, model: "openai/gpt-oss-120b" });
  const [body, req] = create.mock.calls[0];
  expect(body.response_format).toEqual({ type: "json_schema", json_schema: { name: "x", schema: { type: "object" }, strict: true } });
  expect(body.reasoning_effort).toBe("low");
  expect(req.signal).toBeDefined();
});

it("honours GROQ_ADVANCED_MODEL", async () => {
  process.env.GROQ_ADVANCED_MODEL = "openai/gpt-oss-20b";
  create.mockResolvedValue(ok({}));
  await groqStructured("hi", opts);
  expect(create.mock.calls[0][0].model).toBe("openai/gpt-oss-20b");
});

it("retries a transient failure once, then reports unavailable", async () => {
  create.mockRejectedValue(Object.assign(new Error("boom"), { status: 503 }));
  const r = await groqStructured("hi", { ...opts, maxAttempts: 2 });
  expect(r).toEqual({ ok: false, reason: "unavailable" });
  expect(create).toHaveBeenCalledTimes(2);
});

it("does not retry quota or auth errors", async () => {
  create.mockRejectedValueOnce(Object.assign(new Error("quota"), { status: 429 }));
  expect(await groqStructured("hi", opts)).toEqual({ ok: false, reason: "rate_limited" });
  create.mockRejectedValueOnce(Object.assign(new Error("auth"), { status: 401 }));
  expect(await groqStructured("hi", opts)).toEqual({ ok: false, reason: "not_configured" });
  expect(create).toHaveBeenCalledTimes(2);
});

it("without a key, fails clearly and never calls the API", async () => {
  delete process.env.GROQ_API_KEY;
  expect(await groqStructured("hi", opts)).toEqual({ ok: false, reason: "not_configured" });
  expect(create).not.toHaveBeenCalled();
});

it("rejects a token-truncated response even when its JSON happens to parse", async () => {
  create.mockResolvedValue({ ...ok({ actions: [] }), choices: [{ message: { content: '{"actions":[]}' }, finish_reason: "length" }] });
  expect(await groqStructured("many actions", { ...opts, maxAttempts: 1 })).toEqual({ ok: false, reason: "invalid_output" });
});

it("stops retrying when the deadline is spent", async () => {
  create.mockImplementation(() => new Promise((_, reject) => setTimeout(() => reject(Object.assign(new Error("t"), { status: 504 })), 1_200)));
  const started = Date.now();
  const r = await groqStructured("hi", { ...opts, deadlineMs: 2_000, maxAttempts: 3 });
  expect(r.ok).toBe(false);
  expect(Date.now() - started).toBeLessThan(2_600);
});

describe("interpretMessage", () => {
  it("provides enough output space for a complex entry instead of the old 1800-token cap", async () => {
    create.mockResolvedValue(ok({ kind: "chat", query: null, command: null, reply: "Please clarify", clauses: [], actions: [], questions: [] }));
    await interpretMessage({ text: "many activities ".repeat(30) });
    expect(create.mock.calls[0][0].max_completion_tokens).toBe(5000);
  });
  it("passes the draft, earlier questions and the shared prompt", async () => {
    create.mockResolvedValue(ok({ kind: "chat", query: null, command: null, reply: "Hello!", clauses: [], actions: [], questions: [] }));
    const r = await interpretMessage({ text: "hello\nmore", pendingQuestions: ["What unit?"] });
    expect(r).toMatchObject({ ok: true, review: null });
    const body = create.mock.calls[0][0];
    expect(body.messages[0].content).toBe(INTERPRET_SYSTEM_PROMPT);
    expect(body.messages[1].content).toContain("What unit?");
    expect(body.messages[1].content).toContain("hello\nmore");
  });

  it("treats output that breaks the schema as a failure, not a guess", async () => {
    create.mockResolvedValue(ok({ kind: "record", actions: "lots" }));
    expect(await interpretMessage({ text: "sold" })).toMatchObject({ ok: false, reason: "invalid_output" });
  });

  it("treats a proposal that doesn't match the message as a failure", async () => {
    create.mockResolvedValue(ok({ kind: "record", query: null, command: null, reply: null, clauses: [{ text: "sold rice for 500", role: "action" }], actions: [], questions: [] }));
    expect(await interpretMessage({ text: "sold bread" })).toMatchObject({ ok: false, reason: "mismatch" });
  });
});
