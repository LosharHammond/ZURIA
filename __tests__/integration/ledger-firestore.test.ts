/**
 * Ledger adapter against the in-memory FakeFirestore (a mock with
 * transactional semantics — see helpers/fake-firestore.ts). Uses real
 * domain shapes: businesses are owned through `ownerId`.
 */
import { FakeFirestore } from "../helpers/fake-firestore";
import { commitEntry, previewEntry, reverseEntry } from "@/lib/ledger/firestore";
import type { LedgerAction } from "@/lib/ledger/core";
import type { Business, InventoryItem } from "@/types/domain";

let db: FakeFirestore;
const asDb = () => db as unknown as Parameters<typeof commitEntry>[1];

const business = (id: string, ownerId: string): Business => ({
  id, ownerId, ownerName: "Ama Mensah", name: "Ama Provisions", category: "provision",
  location: "Kumasi", preferredLanguage: "english", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
});
const stock = (id: string, businessId: string, productName: string, quantity: number): InventoryItem => ({
  id, businessId, productName, quantity, lowStockThreshold: 5, currency: "GHS, Cedis",
  createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", syncStatus: "synced",
});
const act = (a: Partial<LedgerAction>): LedgerAction => ({
  type: "sale", sourceText: "x", amount: 0, quantity: null, unit: null, productName: null, customerName: null, paymentMethod: "unknown", ...a,
});
const threeActions = [
  act({ type: "stock_purchase", sourceText: "received 234 gari", quantity: 234, unit: "bags", productName: "gari (bags)" }),
  act({ type: "stock_purchase", sourceText: "add 45 oil", quantity: 45, unit: "litres", productName: "oil (litres)" }),
  act({ type: "sale", sourceText: "sold 34 soap", quantity: 34, unit: "pieces", productName: "soap", amount: 170 }),
];
const commit = (over: Partial<Parameters<typeof commitEntry>[0]> = {}) => commitEntry({
  uid: "owner-uid", businessId: "shop", requestId: "req-1", actions: threeActions, channel: "web", text: "msg", ...over,
}, asDb());

beforeEach(() => {
  db = new FakeFirestore();
  db.seed("businesses/shop", business("shop", "owner-uid") as unknown as Record<string, unknown>);
  db.seed("businesses/other", business("other", "someone-else") as unknown as Record<string, unknown>);
  db.seed("inventory/soap1", stock("soap1", "shop", "Soap", 100) as unknown as Record<string, unknown>);
});

describe("commitEntry", () => {
  it("writes all three actions, the stock changes and a receipt together", async () => {
    const result = await commit();
    expect(result.transactions.map((t) => [t.type, t.amount, t.quantity])).toEqual([
      ["stock_purchase", 0, 234], ["stock_purchase", 0, 45], ["sale", 170, 34],
    ]);
    expect(db.all("transactions")).toHaveLength(3);
    expect(db.get("inventory/soap1")!.quantity).toBe(66);
    expect(db.all("inventory").map((i) => i.productName).sort()).toEqual(["Soap", "gari (bags)", "oil (litres)"]);
    expect(db.all("entry_receipts")).toHaveLength(1);
  });

  it("checks ownerId — a userId field on the business grants nothing", async () => {
    db.seed("businesses/shop", { ...business("shop", "someone-else"), userId: "owner-uid" });
    await expect(commit()).rejects.toThrow(/not available for your account/);
    expect(db.all("transactions")).toHaveLength(0);
  });

  it("rejects writing into another owner's business", async () => {
    await expect(commit({ businessId: "other" })).rejects.toThrow(/not available/);
    expect(db.all("transactions")).toHaveLength(0);
  });

  it("is atomic: one failing action means zero effects", async () => {
    const failing = [...threeActions.slice(0, 2), act({ quantity: 500, productName: "soap", amount: 10 })];
    await expect(commit({ actions: failing })).rejects.toThrow(/Not enough soap/);
    expect(db.all("transactions")).toHaveLength(0);
    expect(db.all("inventory")).toHaveLength(1);
    expect(db.get("inventory/soap1")!.quantity).toBe(100);
    expect(db.all("entry_receipts")).toHaveLength(0);
  });

  it("applies a retried request once and returns the same result", async () => {
    const first = await commit();
    const again = await commit();
    expect(again.replayed).toBe(true);
    expect(again.transactions.map((t) => t.id)).toEqual(first.transactions.map((t) => t.id));
    expect(db.all("transactions")).toHaveLength(3);
    expect(db.get("inventory/soap1")!.quantity).toBe(66);
  });

  it("refuses a retry whose content changed", async () => {
    await commit();
    await expect(commit({ actions: threeActions.slice(0, 1) })).rejects.toThrow(/changed/);
  });

  it("treats two distinct requests with identical text as two transactions", async () => {
    await commit({ requestId: "a", actions: [act({ quantity: 1, productName: "soap", amount: 5 })] });
    await commit({ requestId: "b", actions: [act({ quantity: 1, productName: "soap", amount: 5 })] });
    expect(db.all("transactions")).toHaveLength(2);
    expect(db.get("inventory/soap1")!.quantity).toBe(98);
  });

  it("concurrent double-click (same request) applies once", async () => {
    db.yieldBeforeCommit = () => new Promise((r) => setTimeout(r, 5));
    const [a, b] = await Promise.all([commit(), commit()]);
    expect([a.replayed, b.replayed].sort()).toEqual([false, true]);
    expect(db.all("transactions")).toHaveLength(3);
    expect(db.get("inventory/soap1")!.quantity).toBe(66);
  });

  it("concurrent different sales cannot oversell stock", async () => {
    db.yieldBeforeCommit = () => new Promise((r) => setTimeout(r, 5));
    const sell = (id: string) => commit({ requestId: id, actions: [act({ quantity: 60, productName: "soap", amount: 60 })] });
    const results = await Promise.allSettled([sell("x"), sell("y")]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    expect(db.get("inventory/soap1")!.quantity).toBe(40);
  });

  it("concurrent new debts for the same new customer create one debt record", async () => {
    db.yieldBeforeCommit = () => new Promise((r) => setTimeout(r, 5));
    const owe = (id: string) => commit({ requestId: id, actions: [act({ type: "debt", customerName: "Kofi", amount: 20 })] });
    await Promise.all([owe("p"), owe("q")]);
    const debts = db.all("debts");
    expect(debts).toHaveLength(1);
    expect(debts[0]).toMatchObject({ customerName: "kofi", outstandingAmount: 40, originalAmount: 40 });
  });

  it("a failed commit (outage) leaves nothing behind and can be retried", async () => {
    db.failNextCommits = { count: 1, error: new Error("UNAVAILABLE") };
    await expect(commit()).rejects.toThrow("UNAVAILABLE");
    expect(db.all("transactions")).toHaveLength(0);
    const retry = await commit();
    expect(retry.replayed).toBe(false);
    expect(db.all("transactions")).toHaveLength(3);
  });
});

describe("reverseEntry", () => {
  it("undoes a whole entry once, keeping records marked deleted", async () => {
    const saved = await commit();
    const ids = saved.transactions.map((t) => t.id);
    const undo = () => reverseEntry({ uid: "owner-uid", businessId: "shop", requestId: "u1", transactionIds: ids }, asDb());
    await undo();
    const again = await undo();
    expect(again.replayed).toBe(true);
    expect(db.all("transactions").every((t) => t.deleted === true)).toBe(true);
    expect(db.get("inventory/soap1")!.quantity).toBe(100);
    expect(db.all("inventory").find((i) => i.productName === "gari (bags)")!.quantity).toBe(0);
  });

  it("refuses to undo goods that were already sold and changes nothing", async () => {
    const received = await commit({ requestId: "r", actions: [act({ type: "stock_purchase", quantity: 10, unit: "kg", productName: "rice (kg)" })] });
    await commit({ requestId: "s", actions: [act({ quantity: 8, unit: "kg", productName: "rice (kg)", amount: 80 })] });
    await expect(reverseEntry({ uid: "owner-uid", businessId: "shop", requestId: "u", transactionIds: received.transactions.map((t) => t.id) }, asDb()))
      .rejects.toThrow(/below zero/);
    expect(db.all("transactions").some((t) => t.deleted)).toBe(false);
  });

  it("does not let another owner undo", async () => {
    const saved = await commit();
    await expect(reverseEntry({ uid: "intruder", businessId: "shop", requestId: "u", transactionIds: [saved.transactions[0].id] }, asDb()))
      .rejects.toThrow(/not available/);
  });

  it("cannot reverse a transaction from a different business", async () => {
    db.seed("businesses/other", business("other", "owner-uid") as unknown as Record<string, unknown>);
    const saved = await commit();
    await expect(reverseEntry({ uid: "owner-uid", businessId: "other", requestId: "u", transactionIds: [saved.transactions[0].id] }, asDb()))
      .rejects.toThrow(/not available for this business/);
  });
});

describe("previewEntry", () => {
  it("reports insufficient stock at review time without writing", async () => {
    const r = await previewEntry({ uid: "owner-uid", businessId: "shop", channel: "web", actions: [act({ quantity: 101, productName: "soap", amount: 1 })] }, asDb());
    expect(r).toEqual({ ok: false, message: expect.stringMatching(/Not enough soap/) });
    expect(db.commits).toBe(0);
  });
  it("notes products whose stock is not tracked", async () => {
    const r = await previewEntry({ uid: "owner-uid", businessId: "shop", channel: "web", actions: [act({ quantity: 2, productName: "bread", amount: 10 })] }, asDb());
    expect(r).toEqual({ ok: true, untrackedProducts: ["bread"] });
  });
});
