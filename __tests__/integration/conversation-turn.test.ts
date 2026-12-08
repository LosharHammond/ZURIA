/**
 * Shared Telegram/WhatsApp conversation flow with the real store, review,
 * ledger and formatting code over FakeFirestore (an in-memory MOCK). Groq is
 * mocked: each test supplies the proposal a model would return.
 */
import { FakeFirestore } from "../helpers/fake-firestore";

let db: FakeFirestore;
jest.mock("@/lib/firebase/admin", () => ({ getAdminDb: () => db }));

import { handleTurn, type TurnDeps, type TurnInput } from "@/lib/conversation/turn";
import { firestoreStateStore } from "@/lib/conversation/store";
import { commitEntry, previewEntry, reverseEntry } from "@/lib/ledger/firestore";
import { getTodayTransactions } from "@/lib/whatsapp/session";
import { planSchema, type EntryPlan, type PlanAction } from "@/lib/transactions/entry-plan";
import type { InterpretInput, InterpretResult } from "@/lib/transactions/interpret-entry";
import { reviewPlan } from "@/lib/transactions/entry-plan";
import type { AppUser, Business } from "@/types/domain";

const user: AppUser = {
  id: "owner-uid", phoneNumber: "+233241234567", ownerName: "Ama Mensah", businessId: "shop",
  onboardingComplete: true, preferredLanguage: "english", createdAt: "2026-01-01", updatedAt: "2026-01-01",
};
const business: Business = {
  id: "shop", ownerId: "owner-uid", ownerName: "Ama Mensah", name: "Ama Provisions", category: "provision",
  location: "Kumasi", preferredLanguage: "english", createdAt: "2026-01-01", updatedAt: "2026-01-01",
};

const act = (a: Partial<PlanAction> & Pick<PlanAction, "type" | "clauses">): PlanAction => ({
  quantity: null, unit: null, productName: null, unitPrice: null, amount: null, currency: null, customerName: null, paymentMethod: "unknown", adjustment: null, costSkipped: false, ...a,
});
const record = (clauses: Array<string | EntryPlan["clauses"][number]>, actions: PlanAction[], questions: EntryPlan["questions"] = []) =>
  planSchema.parse({ kind: "record", query: null, command: null, reply: null, clauses: clauses.map((c) => (typeof c === "string" ? { text: c, role: "action" } : c)), actions, questions });
const other = (kind: EntryPlan["kind"], extra: Partial<EntryPlan>) =>
  planSchema.parse({ kind, query: null, command: null, reply: null, clauses: [], actions: [], questions: [], ...extra });

/** Script of model answers keyed by the full draft text. */
let script: Record<string, EntryPlan | "outage">;
const interpret = jest.fn(async (input: InterpretInput): Promise<InterpretResult> => {
  const plan = script[input.text];
  if (!plan) throw new Error(`No scripted proposal for: ${JSON.stringify(input.text)}`);
  if (plan === "outage") return { ok: false, reason: "unavailable", message: "ZURIA couldn't read that just now. Please try again. Your message is kept and nothing was saved." };
  return { ok: true, plan, review: plan.kind === "record" ? reviewPlan(input.text, plan) : null };
});

const deps: TurnDeps = {
  store: firestoreStateStore,
  interpret,
  commit: (i) => commitEntry(i),
  reverse: (i) => reverseEntry(i),
  preview: (i) => previewEntry(i),
  query: async (kind) => `REPORT:${kind}`,
  subscribe: async () => "PLANS",
  paymentClaim: async () => null,
  todayTransactions: getTodayTransactions,
  retrieve: async () => ({ allowed: true, limit: null, period: null, used: 1 }),
  lock: async () => {},
};

const say = (text: string, channel: TurnInput["channel"] = "telegram", key = "chat-1") =>
  handleTurn({ channel, key, user, business, plan: "pro", text }, deps);

const MESSAGE = "I received 234 gari today, add 45 oil to the inventory then sold 34 soap";
const firstPlan = record(["I received 234 gari today", "add 45 oil to the inventory", "sold 34 soap"], [
  act({ type: "stock_purchase", clauses: [0], quantity: 234, productName: "gari" }),
  act({ type: "stock_purchase", clauses: [1], quantity: 45, productName: "oil" }),
  act({ type: "sale", clauses: [2], quantity: 34, unit: "pieces", productName: "soap" }),
]);
const ANSWER = "gari is bags, oil is litres, skip the costs and the soap total was 170 cedis";
const answeredPlan = record(
  ["I received 234 gari today", "add 45 oil to the inventory", "sold 34 soap", { text: "gari is bags", role: "detail" }, { text: "oil is litres", role: "detail" }, { text: "skip the costs", role: "detail" }, { text: "the soap total was 170 cedis", role: "detail" }],
  [
    act({ type: "stock_purchase", clauses: [0, 3, 5], quantity: 234, unit: "bags", productName: "gari", costSkipped: true }),
    act({ type: "stock_purchase", clauses: [1, 4, 5], quantity: 45, unit: "litres", productName: "oil", costSkipped: true }),
    act({ type: "sale", clauses: [2, 6], quantity: 34, unit: "pieces", productName: "soap", amount: 170, currency: "cedis" }),
  ],
);

beforeEach(() => {
  db = new FakeFirestore();
  db.seed("businesses/shop", business as unknown as Record<string, unknown>);
  db.seed("inventory/soap", { id: "soap", businessId: "shop", productName: "soap", quantity: 100, lowStockThreshold: 5, currency: "GHS, Cedis", createdAt: "x", updatedAt: "x", syncStatus: "synced" });
  script = { [MESSAGE]: firstPlan, [`${MESSAGE}\n${ANSWER}`]: answeredPlan };
  interpret.mockClear();
});

it("asks for missing units and the soap total, saving nothing until YES", async () => {
  const asked = await say(MESSAGE);
  expect(asked.outcome).toBe("asked");
  expect(asked.reply).toMatch(/unit is the 234 gari/);
  expect(asked.reply).toMatch(/unit is the 45 oil/);
  expect(asked.reply).toMatch(/total sale value for soap/);
  expect(asked.reply).toMatch(/Nothing has been saved/);
  expect(db.all("transactions")).toHaveLength(0);

  // "yes" while questions are open is an answer, not a save.
  script[`${MESSAGE}\nyes`] = firstPlan;
  const notSaved = await say("yes");
  expect(notSaved.outcome).toBe("asked");
  expect(db.all("transactions")).toHaveLength(0);
  delete script[`${MESSAGE}\nyes`];
});

it("merges answers into the same draft, reviews, then saves exactly once", async () => {
  await say(MESSAGE);
  const review = await say(ANSWER.replace(/^/, ""), "telegram").catch((e) => { throw e; });
  // The draft now holds the original line plus the answer line.
  expect(interpret).toHaveBeenLastCalledWith(expect.objectContaining({ text: `${MESSAGE}\n${ANSWER}` }));
  expect(review.outcome).toBe("review");
  expect(review.reply).toMatch(/Check these 3 entries/);
  expect(review.reply).toMatch(/qty 234 bags · cost not given/);
  expect(review.reply).toMatch(/GH₵170/);
  expect(db.all("transactions")).toHaveLength(0);

  const saved = await say("YES");
  expect(saved.outcome).toBe("saved");
  expect(saved.reply).toMatch(/Saved 3 entries/);
  expect(db.all("transactions")).toHaveLength(3);
  expect(db.get("inventory/soap")!.quantity).toBe(66);

  // A second YES (user double-sends) finds nothing waiting and changes nothing.
  const again = await say("yes");
  expect(again.reply).toMatch(/nothing waiting to save/);
  expect(db.all("transactions")).toHaveLength(3);
});

it("keeps the draft through a Groq outage and continues afterwards", async () => {
  await say(MESSAGE);
  script[`${MESSAGE}\n${ANSWER}`] = "outage";
  const failed = await say(ANSWER);
  expect(failed.outcome).toBe("error");
  expect(failed.reply).toMatch(/nothing was saved/);
  script[`${MESSAGE}\n${ANSWER}`] = answeredPlan;
  const retried = await say(ANSWER);
  expect(retried.outcome).toBe("review");
});

it("rejects the whole entry when stock is short, without partial saves", async () => {
  const text = "received 10 bags rice for 300 cedis and sold 500 soap for 50 cedis";
  script[text] = record(["received 10 bags rice for 300 cedis", "sold 500 soap for 50 cedis"], [
    act({ type: "stock_purchase", clauses: [0], quantity: 10, unit: "bags", productName: "rice", amount: 300 }),
    act({ type: "sale", clauses: [1], quantity: 500, unit: "pieces", productName: "soap", amount: 50 }),
  ]);
  const r = await say(text);
  expect(r.reply).toMatch(/Not enough soap/);
  script[`${text}\nyes`] = script[text] as EntryPlan;
  const retry = await say("yes");
  expect(retry.outcome).not.toBe("saved");
  expect(db.all("transactions")).toHaveLength(0);
  expect(db.all("inventory")).toHaveLength(1);
});

it("undo asks first, then reverses the whole last entry once", async () => {
  await say(MESSAGE); await say(ANSWER); await say("yes");
  const prompt = await say("undo");
  expect(prompt.outcome).toBe("undo_prompt");
  expect(db.all("transactions").some((t) => t.deleted)).toBe(false);
  const done = await say("yes");
  expect(done.outcome).toBe("undone");
  expect(db.all("transactions").every((t) => t.deleted)).toBe(true);
  expect(db.get("inventory/soap")!.quantity).toBe(100);
  expect((await say("undo")).reply).toMatch(/no recent entry/);
});

it("NO cancels a reviewed draft", async () => {
  await say(MESSAGE); await say(ANSWER);
  expect((await say("no")).outcome).toBe("cancelled");
  expect((await say("yes")).reply).toMatch(/nothing waiting/);
  expect(db.all("transactions")).toHaveLength(0);
});

it("menu commands work without calling Groq, and reports keep the draft", async () => {
  await say(MESSAGE);
  const report = await say("balance");
  expect(report.reply).toMatch(/^REPORT:summary/);
  expect(report.reply).toMatch(/still have an entry waiting/);
  expect(interpret).toHaveBeenCalledTimes(1);
});

it("chat replies never claim saving or state figures", async () => {
  script["hello"] = other("chat", { reply: "Hi! I've recorded GH₵500 for you." });
  const r = await say("hello");
  expect(r.reply).not.toMatch(/recorded|500/);
});

it("Telegram and WhatsApp give the same answers for the same conversation", async () => {
  const tg = [await say(MESSAGE, "telegram", "t1"), await say(ANSWER, "telegram", "t1")].map((r) => r.reply);
  db.seed("inventory/soap", { id: "soap", businessId: "shop", productName: "soap", quantity: 100, lowStockThreshold: 5, currency: "GHS, Cedis", createdAt: "x", updatedAt: "x", syncStatus: "synced" });
  const wa = [await say(MESSAGE, "whatsapp", "+233241234567"), await say(ANSWER, "whatsapp", "+233241234567")].map((r) => r.reply);
  expect(wa).toEqual(tg);
});

it("a different account on the same chat never sees the previous draft", async () => {
  await say(MESSAGE);
  db.seed("businesses/shop2", { ...business, id: "shop2", ownerId: "other-uid" });
  const r = await handleTurn({ channel: "telegram", key: "chat-1", user: { ...user, id: "other-uid", businessId: "shop2" }, business: { ...business, id: "shop2", ownerId: "other-uid" }, plan: "pro", text: "yes" }, deps);
  expect(r.reply).toMatch(/nothing waiting/);
});

it("entries are never limited; reports are limited by plan", async () => {
  const limited: TurnDeps = { ...deps, retrieve: async () => ({ allowed: false, limit: 15, period: "daily", used: 15 }) };
  const r = await handleTurn({ channel: "whatsapp", key: "w", user, business, plan: "free", text: MESSAGE }, limited);
  expect(r.outcome).toBe("asked");
  const q = await handleTurn({ channel: "whatsapp", key: "w2", user, business, plan: "free", text: "debts" }, limited);
  expect(q.outcome).toBe("limit");
  expect(q.reply).toMatch(/Recording entries is still unlimited/);
});
