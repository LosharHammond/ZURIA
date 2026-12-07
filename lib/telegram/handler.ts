/**
 * ZURIA Telegram bot handler.
 *
 * Telegram-specific work only: linking a chat to a ZURIA account (phone →
 * PIN) and locking. Every business message then goes through the shared
 * conversation turn (lib/conversation/turn.ts), the same flow WhatsApp and
 * the website use.
 *
 * Identity flow for a new Telegram user:
 *  1. User sends any message → bot asks for their ZURIA phone number
 *  2. User sends phone → bot checks if registered
 *  3. Bot asks for PIN (verified, never echoed)
 *  4. PIN correct → chat linked → normal conversation begins
 */

import { createLogger } from "@/lib/observability/logger";
import { hashPin, verifyPin } from "@/lib/security/pin";
import { fmtSystemError, fmtUnregistered } from "@/lib/whatsapp/formatter";
import { getEffectivePlan, getUserByPhone } from "@/lib/whatsapp/session";
import { expireSession } from "@/lib/whatsapp/security";
import { captureZuriaError } from "@/lib/observability/sentry";
import { sendTelegram } from "@/lib/telegram/client";
import { getAdminDb } from "@/lib/firebase/admin";
import { collections } from "@/lib/firebase/collections";
import { APP_URL } from "@/lib/config";
import { handleTurn } from "@/lib/conversation/turn";
import { productionDeps } from "@/lib/conversation/deps";

const logger = createLogger("telegram:handler");

// Collection: telegram_links/{chatId}
// Fields: phone, userId, state, pinAttempts, lockedUntil, updatedAt
const MAX_PIN_ATTEMPTS = 5;
const PIN_LOCK_DURATION_MS = 60 * 60 * 1000; // 1 hour

type TgState = "awaiting_phone" | "awaiting_pin" | "active";

interface TgLink {
  chatId:       string;
  phone?:       string;
  userId?:      string;
  state:        TgState;
  pinAttempts?: number;
  lockedUntil?: string | null;
  updatedAt:    string;
}

async function getTgLink(chatId: string): Promise<TgLink | null> {
  const snap = await getAdminDb().collection(collections.telegramLinks).doc(chatId).get();
  return snap.exists ? (snap.data() as TgLink) : null;
}

async function saveTgLink(chatId: string, data: Partial<TgLink>): Promise<void> {
  await getAdminDb().collection(collections.telegramLinks).doc(chatId).set(
    { chatId, ...data, updatedAt: new Date().toISOString() },
    { merge: true },
  );
}

function normalisePhone(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (digits.startsWith("0") && digits.length === 10) return `+233${digits.slice(1)}`;
  if (digits.startsWith("233") && digits.length === 12) return `+${digits}`;
  return `+${digits}`;
}

// ── Main entry point ─────────────────────────────────────────────────────────

export async function handleTelegram(update: Record<string, unknown>): Promise<void> {
  // Support both `message` and `edited_message` update types so users who
  // edit their first phone-number message still get the flow to continue.
  const message = (
    (update.message ?? update.edited_message) as Record<string, unknown> | undefined
  );

  if (!message) {
    // Non-message update (callback query, inline, channel post, etc.) — log and ignore.
    const updateType = Object.keys(update).filter((k) => k !== "update_id")[0] ?? "unknown";
    logger.info("ignoring non-message update", { updateType });
    return;
  }

  const chatId    = String((message.chat as Record<string, unknown>)?.id ?? "");
  const rawText   = (message.text as string | undefined)?.trim() ?? "";
  const firstName = ((message.from as Record<string, unknown>)?.first_name as string | undefined) ?? "there";

  if (!chatId) return; // no chat to reply to — nothing we can do

  const reply = (text: string) => sendTelegram(chatId, text);

  // ── Non-text content (sticker, photo, voice note, contact, etc.) ──────────
  // Give users friendly feedback instead of silently ignoring them.
  if (!rawText) {
    try {
      await reply(
        "📝 *Please send a text message.*\n\n" +
        "I can only read text right now — just type your message and I'll handle it! 😊"
      );
    } catch {
      // best-effort — don't crash on send failure
    }
    return;
  }

  // ── Top-level error boundary ───────────────────────────────────────────────
  // Any unexpected Firestore error, env-var issue, or unhandled throw is
  // caught here. The user gets a system-error reply rather than silence.
  try {
    await _handleTelegramInner(chatId, rawText, firstName, reply);
  } catch (err) {
    captureZuriaError(err instanceof Error ? err : new Error(String(err)), { extra: { module: "telegram/handler", chatId } });
    try {
      await reply(fmtSystemError());
    } catch {
      // best-effort
    }
  }
}

// ── Inner handler (wrapped by the error boundary above) ───────────────────────

async function _handleTelegramInner(
  chatId: string,
  rawText: string,
  firstName: string,
  reply: (text: string) => Promise<void>
): Promise<void> {
  // ── Step 1: resolve Telegram → ZURIA identity ─────────────────────────────
  const link = await getTgLink(chatId);

  // /start command or brand-new user → always show the welcome prompt
  const isStartCommand = rawText === "/start" || rawText.startsWith("/start ");
  if (!link || isStartCommand) {
    await saveTgLink(chatId, { state: "awaiting_phone", pinAttempts: 0, lockedUntil: null });
    await reply(
      `👋 *Welcome to ZURIA, ${firstName}!*\n\n` +
      `I'm your *AI Business Assistant* — record sales, track debts, check your balance, and more. Available on Telegram, WhatsApp and the web app.\n\n` +
      `To get started, please send me your *ZURIA phone number* (the one you registered with).\n` +
      `Example: *0241234567*\n\n` +
      `Don't have an account yet? Create one at:\n${APP_URL}/signup`
    );
    return;
  }

  // Awaiting phone number
  if (link.state === "awaiting_phone") {
    const phone = normalisePhone(rawText);
    if (!/^\+\d{10,15}$/.test(phone)) {
      await reply("❌ That doesn't look like a valid phone number. Please send your Ghana number, e.g. *0241234567*");
      return;
    }
    // Check if registered
    const lookup = await getUserByPhone(phone);
    if (!lookup) {
      await reply(
        `❌ No ZURIA account found for *${rawText.trim()}*.\n\n` +
        `Please create an account first at:\n${APP_URL}/login\n\n` +
        `Then come back here and send your number again.`
      );
      return;
    }
    // Phone found — ask for PIN (silently, without showing it anywhere)
    await saveTgLink(chatId, { phone, userId: lookup.user.id, state: "awaiting_pin" });
    await reply(
      `✅ Found your account!\n\n` +
      `🔐 Please enter your *4-digit ZURIA PIN* to verify it's you.\n\n` +
      `_Your PIN is never stored or shown in this chat._`
    );
    return;
  }

  // Awaiting PIN — silently verify, never echo the PIN back
  if (link.state === "awaiting_pin") {
    // ── Check if account is locked due to too many wrong PINs ────────────
    if (link.lockedUntil && new Date(link.lockedUntil) > new Date()) {
      await reply(
        "🔒 *Too many wrong PINs. Your Telegram link is locked for 1 hour.*\n\n" +
        "If this wasn't you, please open the ZURIA app and change your PIN immediately. 🙏"
      );
      return;
    }

    const phone = link.phone!;
    const isPinEntry = /^\d{4}$/.test(rawText);
    if (!isPinEntry) {
      await reply("🔐 Please enter your *4-digit PIN* to continue.");
      return;
    }

    // Look up stored PIN and verify
    const lookup = await getUserByPhone(phone);
    if (!lookup || !lookup.pin) {
      await reply("❌ Could not verify your account. Please try sending your phone number again.");
      await saveTgLink(chatId, { state: "awaiting_phone", pinAttempts: 0, lockedUntil: null });
      return;
    }

    const pinCheck = verifyPin(rawText, lookup.pin ?? "");
    const pinCorrect = pinCheck.valid;

    if (!pinCorrect) {
      const attempts = (link.pinAttempts ?? 0) + 1;
      const attemptsLeft = Math.max(0, MAX_PIN_ATTEMPTS - attempts);
      if (attempts >= MAX_PIN_ATTEMPTS) {
        const lockedUntil = new Date(Date.now() + PIN_LOCK_DURATION_MS).toISOString();
        await saveTgLink(chatId, { pinAttempts: attempts, lockedUntil });
        await reply(
          "🔒 *Too many wrong PINs. Your Telegram link is locked for 1 hour.*\n\n" +
          "If this wasn't you, please open the ZURIA app and change your PIN immediately. 🙏"
        );
      } else {
        await saveTgLink(chatId, { pinAttempts: attempts });
        await reply(
          `❌ Incorrect PIN. You have *${attemptsLeft}* ${attemptsLeft === 1 ? "try" : "tries"} left.\n\n` +
          `If you've forgotten your PIN, visit the ZURIA app to reset it.`
        );
      }
      return;
    }

    // PIN correct — activate link, clear lockout counters
    await saveTgLink(chatId, { state: "active", pinAttempts: 0, lockedUntil: null });
    if (pinCheck.needsRehash) {
      getAdminDb().collection(collections.users).doc(lookup.user.id).update({ whatsappPin: hashPin(rawText) }).catch(() => {});
    }
    const { user } = lookup;
    const name = user.ownerName?.split(" ")[0] ?? "there";
    await reply(
      `✅ *Welcome back, ${name}!* 🎉\n\n` +
      `ZURIA is ready. Just tell me what happened in your business:\n` +
      `• "Sold 3 bags of rice for 360 cedis"\n` +
      `• "Ama owes me 200 cedis"\n` +
      `• "balance" — today's report\n` +
      `• "help" — full guide\n\n` +
      `I'll show you each entry to check before anything is saved.\n\n` +
      `_I'm right here for you! 😊_`
    );
    return;
  }

  // ── Step 2: active, linked chat — shared conversation flow ────────────────
  const phone = link.phone!;

  // A bare 4-digit number in an active chat is most likely a PIN; never treat it as business data.
  if (/^\d{4}$/.test(rawText)) {
    await reply("🔐 _That looks like a PIN. You're already signed in — tell me what happened in your business, or send *lock* to sign out._");
    return;
  }

  const lookup = await getUserByPhone(phone);
  if (!lookup || lookup.user.id !== link.userId) {
    await reply(fmtUnregistered());
    return;
  }
  const { user, business } = lookup;
  const result = await handleTurn(
    { channel: "telegram", key: chatId, user, business, plan: getEffectivePlan(user), text: rawText },
    productionDeps(async () => {
      await expireSession(phone);
      await saveTgLink(chatId, { state: "awaiting_pin" });
    }),
  );
  logger.info("turn handled", { outcome: result.outcome });
  await reply(result.reply);
}
