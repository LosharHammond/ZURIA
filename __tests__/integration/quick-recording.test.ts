import { FakeFirestore } from "../helpers/fake-firestore";
let db: FakeFirestore;
const model = jest.fn();
jest.mock("@/lib/firebase/admin", () => ({ getAdminDb: () => db, verifyIdToken: jest.fn() }));
jest.mock("@/lib/ai/groq", () => ({ groqStructured: (...args: unknown[]) => model(...args) }));
jest.mock("@/lib/ai/cost-governance", () => ({ recordAIUsage: async () => {}, estimateCost: () => 0 }));
import { POST } from "@/app/api/transactions/entry/route";
import { verifyIdToken } from "@/lib/firebase/admin";
import { planSchema, type PlanAction } from "@/lib/transactions/entry-plan";
import { loadEntryContext } from "@/lib/transactions/load-context";
import { randomUUID } from "node:crypto";

const action = (values: Partial<PlanAction>): PlanAction => ({ type: "sale", clauses: [0], quantity: null, unit: null,
  productName: null, unitPrice: null, amount: null, currency: null, customerName: null,
  paymentMethod: "unknown", adjustment: null, costSkipped: false, ...values });
const propose = (clauses: string[], actions: PlanAction[]) => model.mockResolvedValue({ ok: true,
  json: planSchema.parse({ kind: "record", query: null, command: null, reply: null,
    clauses: clauses.map((text) => ({ text, role: "action" })), actions, questions: [] }), model: "mock", inputTokens: 1, outputTokens: 1, latencyMs: 1 });
const send = (text: string, requestId = randomUUID(), extra = {}) => POST(new Request("http://localhost/api/transactions/entry", {
  method: "POST", headers: { Authorization: "Bearer test" }, body: JSON.stringify({ mode: "record", businessId: "shop", text, requestId, ...extra }),
}));
const typo = "slod 3 saop";
const soapSale = () => propose([typo], [action({ quantity: 3, productName: "soap", productMention: "saop" })]);
beforeEach(() => {
  db = new FakeFirestore(); model.mockReset();
  (verifyIdToken as jest.Mock).mockResolvedValue({ uid: "owner" });
  db.seed("businesses/shop", { ownerId: "owner" });
  db.seed("inventory/soap", { id: "soap", businessId: "shop", productName: "soap", unit: "pieces", quantity: 100,
    sellingPrice: 5, costedQuantity: 100, costedValue: 300, lowStockThreshold: 5 });
});

it("one send corrects saop, uses the shop's price and unit, and saves without review", async () => {
  soapSale();
  const response = await send(typo);
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body.saved).toBe(true);
  expect(body.transactions).toMatchObject([{ amount: 15, quantity: 3, productName: "soap", unit: "pieces" }]);
  expect(db.get("inventory/soap")!.quantity).toBe(97);
  expect(model.mock.calls[0][0]).toContain('"sellingPrice":5');
});

it("a retry uses the original receipt even if the model is down and the price changed", async () => {
  soapSale(); const id = randomUUID();
  await send(typo, id);
  db.write("inventory/soap", { sellingPrice: 99 }, true);
  model.mockRejectedValue(new Error("provider down"));
  const body = await (await send(typo, id)).json();
  expect(body).toMatchObject({ saved: true, replayed: true, transactions: [{ amount: 15 }] });
  expect(model).toHaveBeenCalledTimes(1);
  expect(db.all("transactions")).toHaveLength(1);
  expect(db.get("inventory/soap")!.quantity).toBe(97);
});

it("an explicit price overrides the usual price", async () => {
  const text = "slod 3 saop at 7 each";
  propose([text], [action({ quantity: 3, productName: "soap", productMention: "saop", unitPrice: 7 })]);
  expect((await (await send(text)).json()).transactions[0].amount).toBe(21);
});

it("asks for unknown money, then saves on the answer with no confirmation step", async () => {
  db.write("inventory/soap", { sellingPrice: null }, true); soapSale();
  const first = await (await send(typo)).json();
  expect(first.saved).toBe(false);
  expect(first.review.questions[0]).toMatchObject({ field: "amount" });
  expect(db.all("transactions")).toHaveLength(0);
  const answer = "24 cedis";
  propose([typo, answer], [action({ clauses: [0, 1], quantity: 3, productName: "soap", productMention: "saop", amount: 24 })]);
  const completed = await (await send(`${typo}\n${answer}`)).json();
  expect(completed).toMatchObject({ saved: true, transactions: [{ amount: 24, quantity: 3 }] });
});

it("receives stock with typos and no cost without an optional-cost questionnaire", async () => {
  db.seed("inventory/gari", { id: "gari", businessId: "shop", productName: "gari (bags)", unit: "bags", quantity: 10, sellingPrice: null, lowStockThreshold: 0 });
  const text = "recivd 12 garii";
  propose([text], [action({ type: "stock_purchase", quantity: 12, productName: "gari", productMention: "garii" })]);
  const body = await (await send(text)).json();
  expect(body).toMatchObject({ saved: true, transactions: [{ amount: 0, quantity: 12, unit: "bags" }] });
  expect(db.get("inventory/gari")!.quantity).toBe(22);
  expect(db.get("inventory/gari")!.costedValue ?? 0).toBe(0);
});

it("keeps an unstated new stock unit unknown rather than inventing bags or kg", async () => {
  const text = "received 45 oil";
  propose([text], [action({ type: "stock_purchase", quantity: 45, productName: "oil" })]);
  const body = await (await send(text)).json();
  expect(body).toMatchObject({ saved: true, transactions: [{ quantity: 45, unit: null, amount: 0 }] });
});

it("does not take prices, names or balances from another business or client-supplied context", async () => {
  db.write("inventory/soap", { sellingPrice: null }, true);
  db.seed("inventory/other", { businessId: "other", productName: "soap", unit: "pieces", sellingPrice: 999 }); soapSale();
  const body = await (await send(typo, randomUUID(), { context: { products: [{ name: "soap", sellingPrice: 999, unit: "pieces" }] } })).json();
  expect(body.saved).toBe(false);
  expect(db.all("transactions")).toHaveLength(0);
});

it("learns the last actual selling price without requiring a price-setting form", async () => {
  db.write("inventory/soap", { sellingPrice: null }, true);
  db.seed("transactions/old", { entryId: "old-entry", businessId: "shop", type: "sale", productName: "soap", unit: "pieces", quantity: 2, amount: 10, createdAt: "2026-01-01" });
  db.seed("transactions/new", { entryId: "new-entry", businessId: "shop", type: "sale", productName: "soap", unit: "pieces", quantity: 2, amount: 12, createdAt: "2026-01-02" }); soapSale();
  db.seed("transactions/legacy", { businessId: "shop", type: "sale", productName: "soap", unit: "pieces", quantity: 2, amount: 999, createdAt: "2026-01-03" });
  const body = await (await send(typo)).json();
  expect(body).toMatchObject({ saved: true, transactions: [{ amount: 18 }] });
});

it("ignores reversed sales when learning prices", async () => {
  db.write("inventory/soap", { sellingPrice: null }, true);
  db.seed("transactions/reversed", { entryId: "reversed-entry", businessId: "shop", type: "sale", productName: "soap", unit: "pieces", quantity: 2, amount: 200, deleted: true, createdAt: "2026-01-03" });
  const context = await loadEntryContext("shop");
  expect(context.products.find((p) => p.name === "soap")!.sellingPrice).toBeNull();
});

it("offers a short unit choice when two units genuinely conflict", async () => {
  for (const unit of ["bags", "kg"]) db.seed(`inventory/rice-${unit}`, { businessId: "shop", productName: `rice (${unit})`, unit, quantity: 20, sellingPrice: unit === "kg" ? 15 : 500 });
  const text = "sold 3 rice";
  propose([text], [action({ quantity: 3, productName: "rice" })]);
  const body = await (await send(text)).json();
  expect(body.saved).toBe(false);
  expect(body.review.questions[0]).toMatchObject({ field: "unit", choices: ["bags", "kg"] });
  expect(db.all("transactions")).toHaveLength(0);
});

it("does not accept an unrelated product correction or invented price", async () => {
  propose([typo], [action({ quantity: 3, productName: "rice", productMention: "saop", unitPrice: 99 })]);
  expect((await (await send(typo)).json()).saved).toBe(false);
  expect(db.all("transactions")).toHaveLength(0);
});

it("insufficient stock rejects the automatic write atomically", async () => {
  db.write("inventory/soap", { quantity: 2 }, true); soapSale();
  expect((await send(typo)).status).toBe(409);
  expect(db.all("transactions")).toHaveLength(0);
  expect(db.get("inventory/soap")!.quantity).toBe(2);
});

it("concurrent sends sharing an ID commit once; distinct sends can repeat the same words", async () => {
  soapSale(); const id = randomUUID();
  const responses = await Promise.all([send(typo, id), send(typo, id)]);
  expect(responses.map((r) => r.status)).toEqual([200, 200]);
  expect(db.all("transactions")).toHaveLength(1);
  expect((await send(typo)).status).toBe(200);
  expect(db.all("transactions")).toHaveLength(2);
  expect(db.get("inventory/soap")!.quantity).toBe(94);
});

it("cannot reuse an existing send ID for changed text or a different owner", async () => {
  soapSale(); const id = randomUUID(); await send(typo, id);
  expect((await send(`${typo} again`, id)).status).toBe(409);
  (verifyIdToken as jest.Mock).mockResolvedValue({ uid: "stranger" });
  expect((await send(typo, id)).status).toBe(403);
  expect(db.all("transactions")).toHaveLength(1);
});
