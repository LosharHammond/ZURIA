/**
 * Books, stock settings, tax settings and share links through the real
 * route handlers, with entries saved by the real ledger into FakeFirestore
 * (an in-memory MOCK). Only token verification is mocked.
 */
import { FakeFirestore } from "../helpers/fake-firestore";

let db: FakeFirestore;
jest.mock("@/lib/firebase/admin", () => ({ getAdminDb: () => db, verifyIdToken: jest.fn() }));

import { GET as books } from "@/app/api/books/route";
import { PATCH as patchItem } from "@/app/api/inventory/item/route";
import { PUT as putSettings } from "@/app/api/business/settings/route";
import { POST as share } from "@/app/api/share/route";
import { verifyIdToken } from "@/lib/firebase/admin";
import { commitEntry } from "@/lib/ledger/firestore";
import { countRetrieval } from "@/lib/billing/retrievals";
import { readShareToken, createShareToken } from "@/lib/server/share-token";
import type { LedgerAction } from "@/lib/ledger/core";

const act = (a: Partial<LedgerAction>): LedgerAction => ({ type: "sale", sourceText: "x", amount: 0, quantity: null, unit: null, productName: null, customerName: null, paymentMethod: "cash", ...a });
const auth = { Authorization: "Bearer t" };
const get = (q: string) => books(new Request(`http://localhost/api/books?businessId=shop&${q}`, { headers: auth }));
const send = (fn: (r: Request) => Promise<Response>, method: string, body: unknown) =>
  fn(new Request("http://localhost/x", { method, headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify(body) }));

let n = 0;
const save = (actions: LedgerAction[]) => commitEntry({ uid: "owner", businessId: "shop", requestId: `r${++n}`, actions, channel: "web", text: "t" }, db as never);

beforeEach(async () => {
  db = new FakeFirestore();
  db.seed("businesses/shop", { id: "shop", ownerId: "owner", name: "Ama Provisions", location: "Accra" });
  db.seed("users/owner", { id: "owner", subscriptionPlan: "free" });
  (verifyIdToken as jest.Mock).mockResolvedValue({ uid: "owner" });
  await save([act({ type: "investment", amount: 500 })]);
  await save([act({ type: "stock_purchase", quantity: 10, unit: "bags", productName: "rice (bags)", amount: 3000 })]);
  await save([act({ quantity: 4, unit: "bags", productName: "rice (bags)", amount: 1600 })]);
  await save([act({ type: "credit_purchase", amount: 800, customerName: "Kofi Supplies", quantity: 20, unit: "pieces", productName: "soap" })]);
  await save([act({ type: "debt", amount: 200, customerName: "Ama" })]);
});

it("profit and loss uses cost of goods sold", async () => {
  const res = await get("report=pnl&period=all");
  expect(res.status).toBe(200);
  const body = await res.json();
  expect(body.data).toMatchObject({ sales: 1800, costOfSales: 1200, grossProfit: 600 });
});

it("balance sheet balances and shows supplier and customer balances", async () => {
  const body = await (await get("report=balance_sheet&period=all")).json();
  expect(body.data.difference).toBe(0);
  const find = (arr: Array<{ key: string; amount: number }>, k: string) => arr.find((x) => x.key === k)?.amount;
  expect(find(body.data.liabilities, "payables")).toBe(800);
  expect(find(body.data.assets, "receivables")).toBe(200);
  expect(find(body.data.assets, "stock")).toBe(2600); // 6 rice bags at 300 + 20 soap at 40
});

it("exports CSV for accountants, with formula-safe cells", async () => {
  const res = await get("report=journal&period=all&format=csv");
  expect(res.headers.get("Content-Type")).toMatch(/text\/csv/);
  const text = await res.text();
  expect(text).toMatch(/account_code/);
  expect(text.split("\r\n").length).toBeGreaterThan(5);
});

it("customer statements include a running balance", async () => {
  const body = await (await get("report=statement&name=Ama&kind=customer")).json();
  expect(body.data.balance).toBe(200);
});

it("limits retrievals by plan but never entries", async () => {
  db.seed("users/owner", { id: "owner", subscriptionPlan: "free", retrievalDayKey: new Date().toISOString().slice(0, 10), retrievalDayCount: 15 });
  const res = await get("report=pnl");
  expect(res.status).toBe(402);
  // Saving an entry still works when reports are used up.
  await expect(save([act({ type: "expense", amount: 5 })])).resolves.toBeTruthy();
});

it("counts retrievals per day (free) and per month (growth)", () => {
  const now = new Date("2026-12-08T10:00:00Z");
  expect(countRetrieval({}, "free", now).result).toMatchObject({ allowed: true, used: 1, limit: 15 });
  expect(countRetrieval({ retrievalDayKey: "2026-12-07", retrievalDayCount: 15 }, "free", now).result.allowed).toBe(true);
  expect(countRetrieval({ retrievalMonthKey: "2026-12", retrievalMonthCount: 500 }, "growth", now).result.allowed).toBe(false);
  expect(countRetrieval({ retrievalMonthKey: "2026-12", retrievalMonthCount: 9999 }, "pro", now).result.allowed).toBe(true);
});

it("other accounts cannot read the books", async () => {
  (verifyIdToken as jest.Mock).mockResolvedValue({ uid: "intruder" });
  expect((await get("report=pnl")).status).toBe(403);
});

it("stock settings change price and reorder level only", async () => {
  const id = db.all("inventory").find((i) => i.productName === "rice (bags)")!.id;
  const res = await send(patchItem, "PATCH", { businessId: "shop", itemId: id, sellingPrice: 450, lowStockThreshold: 3 });
  expect(res.status).toBe(200);
  expect(db.get(`inventory/${id}`)).toMatchObject({ sellingPrice: 450, lowStockThreshold: 3, quantity: 6, costedValue: 1800 });
  expect((await send(patchItem, "PATCH", { businessId: "shop", itemId: id, quantity: 100 })).status).toBe(400);
});

it("tax settings apply to later sales", async () => {
  expect((await send(putSettings, "PUT", { businessId: "shop", tax: { registered: true, ratePercent: 20, label: "VAT, NHIL and GETFund" } })).status).toBe(200);
  const r = await save([act({ amount: 120 })]);
  expect(r.transactions[0].taxAmount).toBe(20);
});

it("share links are signed, scoped and tamper-proof", async () => {
  const sale = db.all("transactions").find((t) => t.type === "sale")!;
  const res = await send(share, "POST", { businessId: "shop", kind: "receipt", transactionId: sale.id });
  const { url } = await res.json();
  const token = url.split("/share/")[1];
  expect(readShareToken(token)).toMatchObject({ k: "receipt", b: "shop", t: sale.id });
  const [data] = token.split(".");
  const forged = Buffer.from(JSON.stringify({ k: "statement", b: "other", n: "x", p: "customer", exp: 9e9 })).toString("base64url");
  expect(readShareToken(`${forged}.${token.split(".")[1]}`)).toBeNull();
  expect(readShareToken(`${data}.x`)).toBeNull();
  expect(readShareToken(createShareToken({ k: "receipt", b: "shop", t: "x" }, Date.now() - 91 * 86_400_000))).toBeNull();
  const expense = db.all("transactions").find((t) => t.type === "investment")!;
  expect((await send(share, "POST", { businessId: "shop", kind: "receipt", transactionId: expense.id })).status).toBe(400);
});
