/**
 * Ledger against the real Firestore EMULATOR (not a mock). Skipped unless
 * FIRESTORE_EMULATOR_HOST is set. Run locally with:
 *
 *   npm run test:emulator
 *
 * (uses `npx firebase-tools emulators:exec --only firestore`; needs Java).
 * These tests never touch a real project: the emulator host must be set
 * and the project ID is a throwaway "demo-" project.
 */
import { getApps, initializeApp } from "firebase-admin/app";
import { getFirestore, type Firestore } from "firebase-admin/firestore";
import { commitEntry, reverseEntry } from "@/lib/ledger/firestore";
import type { LedgerAction } from "@/lib/ledger/core";

const host = process.env.FIRESTORE_EMULATOR_HOST;
const run = host ? describe : describe.skip;

run("ledger on the Firestore emulator", () => {
  let db: Firestore;
  const project = "demo-zuria-ledger";
  const act = (a: Partial<LedgerAction>): LedgerAction => ({ type: "sale", sourceText: "x", amount: 0, quantity: null, unit: null, productName: null, customerName: null, paymentMethod: "unknown", ...a });

  beforeAll(() => {
    const app = getApps().find((a) => a.name === "emulator-test") ?? initializeApp({ projectId: project }, "emulator-test");
    db = getFirestore(app);
  });

  beforeEach(async () => {
    await fetch(`http://${host}/emulator/v1/projects/${project}/databases/(default)/documents`, { method: "DELETE" });
    await db.collection("businesses").doc("shop").set({ id: "shop", ownerId: "owner", name: "Shop" });
    await db.collection("inventory").doc("soap").set({ id: "soap", businessId: "shop", productName: "soap", quantity: 10, lowStockThreshold: 5 });
  });

  it("commits atomically and replays idempotently", async () => {
    const input = { uid: "owner", businessId: "shop", requestId: "r1", channel: "web" as const, text: "t",
      actions: [act({ type: "stock_purchase", quantity: 5, unit: "kg", productName: "rice (kg)" }), act({ quantity: 4, productName: "soap", amount: 20 })] };
    await commitEntry(input, db);
    const again = await commitEntry(input, db);
    expect(again.replayed).toBe(true);
    expect((await db.collection("transactions").get()).size).toBe(2);
    expect((await db.collection("inventory").doc("soap").get()).data()!.quantity).toBe(6);
  });

  it("writes nothing when any action fails", async () => {
    await expect(commitEntry({ uid: "owner", businessId: "shop", requestId: "r2", channel: "web", text: "t",
      actions: [act({ type: "stock_purchase", quantity: 5, unit: "kg", productName: "rice (kg)" }), act({ quantity: 50, productName: "soap", amount: 20 })] }, db))
      .rejects.toThrow(/Not enough soap/);
    expect((await db.collection("transactions").get()).size).toBe(0);
    expect((await db.collection("inventory").get()).size).toBe(1);
  });

  it("concurrent sales never oversell", async () => {
    const sell = (id: string) => commitEntry({ uid: "owner", businessId: "shop", requestId: id, channel: "web", text: "t", actions: [act({ quantity: 6, productName: "soap", amount: 6 })] }, db);
    const results = await Promise.allSettled([sell("a"), sell("b")]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((await db.collection("inventory").doc("soap").get()).data()!.quantity).toBe(4);
  });

  it("checks ownerId and reverses entries", async () => {
    await expect(commitEntry({ uid: "intruder", businessId: "shop", requestId: "x", channel: "web", text: "t", actions: [act({ type: "expense", amount: 5 })] }, db)).rejects.toThrow(/not available/);
    const saved = await commitEntry({ uid: "owner", businessId: "shop", requestId: "r3", channel: "web", text: "t", actions: [act({ quantity: 2, productName: "soap", amount: 10 })] }, db);
    await reverseEntry({ uid: "owner", businessId: "shop", requestId: "u", transactionIds: saved.transactions.map((t) => t.id) }, db);
    expect((await db.collection("inventory").doc("soap").get()).data()!.quantity).toBe(10);
    expect((await db.collection("transactions").doc(saved.transactions[0].id).get()).data()!.deleted).toBe(true);
  });
});
