/**
 * Channel paths end to end over FakeFirestore (an in-memory MOCK):
 *  - WhatsApp: the real Twilio webhook route → PIN session → shared turn.
 *  - Telegram: the real handler (linked chat) → shared turn → sendTelegram.
 * Groq and outbound Telegram HTTP are mocked; no real provider is called.
 */
import { FakeFirestore } from "../helpers/fake-firestore";

let db: FakeFirestore;
const groqStructured = jest.fn();
const sent: Array<{ chatId: string; text: string }> = [];
jest.mock("@/lib/firebase/admin", () => ({ getAdminDb: () => db }));
jest.mock("@/lib/ai/groq", () => ({ groqStructured: (...a: unknown[]) => groqStructured(...a) }));
jest.mock("@/lib/ai/cost-governance", () => ({ recordAIUsage: async () => {}, estimateCost: () => 0 }));
jest.mock("@/lib/telegram/client", () => ({ sendTelegram: async (chatId: string, text: string) => { sent.push({ chatId, text }); } }));
jest.mock("@/lib/observability/sentry", () => ({ captureZuriaError: jest.fn() }));

import { NextRequest } from "next/server";
import { POST as whatsappWebhook } from "@/app/api/whatsapp/webhook/route";
import { handleTelegram } from "@/lib/telegram/handler";

const PHONE = "+233241234567";
const proposal = (text: string) => ({
  kind: "record", query: null, command: null, reply: null,
  clauses: [{ text, role: "action" }],
  actions: [{ type: "sale", clauses: [0], quantity: 34, unit: "pieces", productName: "soap", unitPrice: null, amount: null, currency: null, customerName: null, paymentMethod: "unknown", adjustment: null, costSkipped: false }],
  questions: [],
});

beforeEach(() => {
  db = new FakeFirestore();
  sent.length = 0;
  groqStructured.mockReset();
  db.seed("users/owner-uid", { id: "owner-uid", phoneNumber: PHONE, ownerName: "Ama Mensah", businessId: "shop", whatsappPin: "1234", subscriptionPlan: "pro", onboardingComplete: true, preferredLanguage: "english", createdAt: "x", updatedAt: "x" });
  db.seed("businesses/shop", { id: "shop", ownerId: "owner-uid", ownerName: "Ama Mensah", name: "Ama Provisions", category: "provision", location: "Accra", preferredLanguage: "english", createdAt: "x", updatedAt: "x" });
  db.seed(`whatsapp_sessions/${PHONE}`, { phone: PHONE, businessId: "shop", userId: "owner-uid", ownerName: "Ama Mensah", state: "active", failedAttempts: 0, verifiedAt: "x", expiresAt: new Date(Date.now() + 3_600_000).toISOString(), lockedAt: null, lastMessageAt: "x" });
});

const twilio = (body: string, sid: string) => whatsappWebhook(new NextRequest("http://localhost/api/whatsapp/webhook", {
  method: "POST",
  headers: { "Content-Type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ From: `whatsapp:${PHONE}`, Body: body, MessageSid: sid }).toString(),
}));

it("WhatsApp: 'sold 34 soap' asks for the total — no GH₵34 sale is saved", async () => {
  groqStructured.mockResolvedValue({ ok: true, json: proposal("sold 34 soap"), model: "m", inputTokens: 1, outputTokens: 1, latencyMs: 1 });
  const res = await twilio("sold 34 soap", "SM1");
  const xml = await res.text();
  expect(res.status).toBe(200);
  expect(xml).toContain("total sale value for soap");
  expect(db.all("transactions")).toHaveLength(0);
});

it("WhatsApp: a redelivered webhook (same MessageSid) is handled once", async () => {
  groqStructured.mockResolvedValue({ ok: true, json: proposal("sold 34 soap"), model: "m", inputTokens: 1, outputTokens: 1, latencyMs: 1 });
  await twilio("sold 34 soap", "SM2");
  const dup = await (await twilio("sold 34 soap", "SM2")).text();
  expect(dup).toContain("<Message></Message>");
  expect(groqStructured).toHaveBeenCalledTimes(1);
});

it("WhatsApp: Groq outage gives a clear reply and saves nothing", async () => {
  groqStructured.mockResolvedValue({ ok: false, reason: "unavailable" });
  const xml = await (await twilio("sold 3 soap for 15 cedis", "SM3")).text();
  expect(xml).toMatch(/nothing was saved/);
  expect(db.all("transactions")).toHaveLength(0);
});

it("Telegram: a linked chat uses the same shared flow", async () => {
  db.seed("telegram_links/555", { chatId: "555", phone: PHONE, userId: "owner-uid", state: "active", updatedAt: "x" });
  groqStructured.mockResolvedValue({ ok: true, json: proposal("sold 34 soap"), model: "m", inputTokens: 1, outputTokens: 1, latencyMs: 1 });
  await handleTelegram({ update_id: 1, message: { chat: { id: 555 }, from: { first_name: "Ama" }, text: "sold 34 soap" } });
  expect(sent).toHaveLength(1);
  expect(sent[0].text).toContain("total sale value for soap");
  expect(db.all("transactions")).toHaveLength(0);
});

it("Telegram: a chat linked to one account cannot act for a different account", async () => {
  db.seed("telegram_links/556", { chatId: "556", phone: PHONE, userId: "someone-else", state: "active", updatedAt: "x" });
  await handleTelegram({ update_id: 2, message: { chat: { id: 556 }, from: { first_name: "X" }, text: "sold 34 soap" } });
  expect(groqStructured).not.toHaveBeenCalled();
  expect(sent[0].text).toMatch(/not registered/i);
});
