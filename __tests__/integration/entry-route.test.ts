/**
 * The website's actual request path: POST /api/transactions/entry with the
 * real route, interpretation service, review, ledger and FakeFirestore (an
 * in-memory MOCK). Only the Groq HTTP call and token verification are mocked.
 */
import { FakeFirestore } from "../helpers/fake-firestore";

let db: FakeFirestore;
const groqStructured = jest.fn();
jest.mock("@/lib/firebase/admin", () => ({ getAdminDb: () => db, verifyIdToken: jest.fn() }));
jest.mock("@/lib/ai/groq", () => ({ groqStructured: (...a: unknown[]) => groqStructured(...a) }));
jest.mock("@/lib/ai/cost-governance", () => ({ recordAIUsage: async () => {}, estimateCost: () => 0 }));

import { POST } from "@/app/api/transactions/entry/route";
import { verifyIdToken } from "@/lib/firebase/admin";
import type { Business } from "@/types/domain";

const business = (id: string, ownerId: string): Business => ({
  id, ownerId, ownerName: "Ama", name: "Ama Provisions", category: "provision", location: "Accra",
  preferredLanguage: "english", createdAt: "2026-01-01", updatedAt: "2026-01-01",
});
const post = (body: unknown) => POST(new Request("http://localhost/api/transactions/entry", {
  method: "POST", headers: { Authorization: "Bearer token" }, body: JSON.stringify(body),
}));
const plan = (clauses: string[], actions: unknown[], kind = "record") => ({
  kind, query: null, command: null, reply: null,
  clauses: clauses.map((text) => ({ text, role: "action" })), actions, questions: [],
});
const sale = (over: Record<string, unknown>) => ({
  type: "sale", clauses: [0], quantity: null, unit: null, productName: null, unitPrice: null, amount: null,
  currency: null, customerName: null, paymentMethod: "unknown", adjustment: null, costSkipped: false, ...over,
});
const modelReturns = (json: unknown) => groqStructured.mockResolvedValue({ ok: true, json, model: "openai/gpt-oss-120b", inputTokens: 1, outputTokens: 1, latencyMs: 1 });

let uid = 0;
beforeEach(() => {
  db = new FakeFirestore();
  db.seed("businesses/shop", business("shop", `owner-${++uid}`) as unknown as Record<string, unknown>);
  db.seed("inventory/soap", { id: "soap", businessId: "shop", productName: "soap", quantity: 100, lowStockThreshold: 5, currency: "GHS, Cedis", createdAt: "x", updatedAt: "x", syncStatus: "synced" });
  (verifyIdToken as jest.Mock).mockResolvedValue({ uid: `owner-${uid}` });
  groqStructured.mockReset();
});

it("review → save → retry → undo through the real route", async () => {
  const text = "sold 3 soap at 20 cedis each";
  const proposal = plan([text], [sale({ quantity: 3, unit: "pieces", productName: "soap", unitPrice: 20 })]);
  modelReturns(proposal);

  const review = await post({ mode: "review", businessId: "shop", text });
  expect(review.status).toBe(200);
  const body = await review.json();
  expect(body.review).toMatchObject({ ready: true, actions: [{ quantity: 3, unitPrice: 20, amount: 60 }] });
  expect(db.all("transactions")).toHaveLength(0); // review never writes

  const requestId = "0b8c2f7e-3c55-4a5e-9a51-3f1f1d1b2c3d";
  const save = () => post({ mode: "save", businessId: "shop", text, plan: body.plan, requestId });
  const first = await save();
  expect(first.status).toBe(200);
  const second = await save(); // network retry
  expect((await second.json()).replayed).toBe(true);
  expect(db.all("transactions")).toHaveLength(1);
  expect(db.get("inventory/soap")!.quantity).toBe(97);

  const ids = db.all("transactions").map((t) => t.id);
  const undo = await post({ mode: "undo", businessId: "shop", requestId: "7d4c7c1a-6c0b-4a8e-8f43-2a9f5a3c1b10", transactionIds: ids });
  expect(undo.status).toBe(200);
  expect(db.get("inventory/soap")!.quantity).toBe(100);
});

it("save re-reviews the proposal: a quantity smuggled in as money is refused", async () => {
  const text = "sold 34 soap";
  const tampered = plan([text], [sale({ quantity: 34, unit: "pieces", productName: "soap", amount: 34 })]);
  const res = await post({ mode: "save", businessId: "shop", text, plan: tampered, requestId: "9f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f" });
  expect(res.status).toBe(409);
  expect(db.all("transactions")).toHaveLength(0);
});

it("returns the questions for the three-action message without writing", async () => {
  const text = "I received 234 gari today, add 45 oil to the inventory then sold 34 soap";
  modelReturns(plan(["I received 234 gari today", "add 45 oil to the inventory", "sold 34 soap"], [
    sale({ type: "stock_purchase", clauses: [0], quantity: 234, productName: "gari" }),
    sale({ type: "stock_purchase", clauses: [1], quantity: 45, productName: "oil" }),
    sale({ clauses: [2], quantity: 34, unit: "pieces", productName: "soap" }),
  ]));
  const body = await (await post({ mode: "review", businessId: "shop", text })).json();
  expect(body.review.ready).toBe(false);
  expect(body.review.questions.map((q: { text: string }) => q.text).join(" ")).toMatch(/gari.*oil.*soap/s);
  expect(db.all("transactions")).toHaveLength(0);
});

it("flags insufficient stock during review", async () => {
  const text = "sold 500 soap for 100 cedis";
  modelReturns(plan([text], [sale({ quantity: 500, unit: "pieces", productName: "soap", amount: 100 })]));
  const body = await (await post({ mode: "review", businessId: "shop", text })).json();
  expect(body.review.ready).toBe(false);
  expect(body.review.questions[0]).toMatchObject({ field: "stock" });
});

it("owner checks use ownerId; another account gets 403 and the model is never called", async () => {
  (verifyIdToken as jest.Mock).mockResolvedValue({ uid: "intruder" });
  db.seed("businesses/shop", { ...business("shop", "someone"), userId: "intruder" });
  const res = await post({ mode: "review", businessId: "shop", text: "sold soap for 5 cedis" });
  expect(res.status).toBe(403);
  expect(groqStructured).not.toHaveBeenCalled();
});

it("a legitimate owner is not told 'business not found'", async () => {
  modelReturns(plan(["sold soap for 5 cedis"], [sale({ productName: "soap", amount: 5 })]));
  const res = await post({ mode: "review", businessId: "shop", text: "sold soap for 5 cedis" });
  expect(res.status).toBe(200);
});

it("provider outage: 503 with a clear message, nothing saved", async () => {
  groqStructured.mockResolvedValue({ ok: false, reason: "unavailable" });
  const res = await post({ mode: "review", businessId: "shop", text: "sold soap for 5 cedis" });
  expect(res.status).toBe(503);
  expect((await res.json()).error).toMatch(/nothing was saved/);
  expect(db.all("transactions")).toHaveLength(0);
});

it("rejects unauthenticated and malformed requests before any work", async () => {
  (verifyIdToken as jest.Mock).mockResolvedValueOnce(null);
  expect((await post({ mode: "review", businessId: "shop", text: "x" })).status).toBe(401);
  expect((await post({ mode: "review", businessId: "../x", text: "x" })).status).toBe(400);
  expect((await post({ mode: "review", businessId: "shop", text: "x".repeat(2001) })).status).toBe(400);
  expect(groqStructured).not.toHaveBeenCalled();
});

it("reviews a complete paragraph beyond the former 500-character limit without saving", async () => {
  const text = `${"Hello. ".repeat(80)}Sold soap for GH₵34.`;
  modelReturns({ ...plan([], []), clauses: [{ text, role: "unclear" }], questions: [{ action: null, text: "Which activities should I record?" }] });
  const response = await post({ mode: "review", businessId: "shop", text });
  expect(response.status).toBe(200);
  expect(groqStructured.mock.calls[0][0]).toContain(text);
  expect(db.all("transactions")).toHaveLength(0);
});

it("non-record messages get guidance instead of a review", async () => {
  modelReturns(plan([], [], "query"));
  const body = await (await post({ mode: "review", businessId: "shop", text: "how much did I sell?" })).json();
  expect(body.review).toBeNull();
  expect(body.message).toMatch(/records sales/);
});
