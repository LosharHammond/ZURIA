/**
 * ZURIA WhatsApp handler (Twilio sandbox).
 *
 * WhatsApp-specific work only: account lookup by phone, PIN-protected
 * session, lock/expiry and suspicious-activity checks. Every business
 * message then goes through the shared conversation turn
 * (lib/conversation/turn.ts) — the same flow as Telegram and the website.
 * Returns the reply text; the webhook sends it as TwiML.
 */

import { logError } from "@/lib/server/error-logger";
import { fmtSystemError, fmtUnregistered } from "@/lib/whatsapp/formatter";
import { getEffectivePlan, getUserByPhone } from "@/lib/whatsapp/session";
import {
  expireSession, getOrCreateSession, isSessionActive, isSuspiciousActivity, stampSenderPhone, verifyPin,
} from "@/lib/whatsapp/security";
import { handleTurn } from "@/lib/conversation/turn";
import { productionDeps } from "@/lib/conversation/deps";

// 4 digits only → PIN attempt
function looksLikePin(text: string): boolean {
  return /^\d{4}$/.test(text.trim());
}

export async function handleMessage(fromPhone: string, rawText: string): Promise<string> {
  let lookup: Awaited<ReturnType<typeof getUserByPhone>>;
  try {
    lookup = await getUserByPhone(fromPhone);
  } catch (err) {
    await logError("[handler] getUserByPhone", err, { phone: fromPhone });
    return fmtSystemError();
  }

  if (!lookup) {
    return fmtUnregistered();
  }

  const { user, business, pin: storedPin } = lookup;
  const text = rawText.trim();
  const bName = business.name;

  // ── If no PIN is set yet, guide user to set one ──────────────────────────
  if (!storedPin) {
    return [
      `👋 Welcome *${user.ownerName}*! 😊 I'm *ZURIA*, your AI Business Assistant for *${bName}*.`,
      "",
      "Before we start, you need a 4-digit PIN to keep your account safe.",
      "",
      "👉 Open the ZURIA app → Profile → Set WhatsApp PIN",
      "",
      "_Once you set it, come back here and we'll get started! 🚀_",
    ].join("\n");
  }

  // ── Get or create WhatsApp session ──────────────────────────────────────
  let session: Awaited<ReturnType<typeof getOrCreateSession>>;
  try {
    session = await getOrCreateSession(fromPhone, business.id, user.id, user.ownerName);
  } catch (err) {
    await logError("[handler] getOrCreateSession", err, { phone: fromPhone });
    return fmtSystemError();
  }

  // ── Locked account ──────────────────────────────────────────────────────
  if (session.state === "locked") {
    return [
      "🔒 *Your account is locked for 1 hour.*",
      "",
      "Too many wrong PINs were entered.",
      "",
      "Come back in an hour and try again. 🙏",
      "If it wasn't you, please open the ZURIA app right away.",
    ].join("\n");
  }

  // ── Session waiting for PIN ─────────────────────────────────────────────
  if (session.state === "pending_pin") {
    if (!looksLikePin(text)) {
      return [
        `🔐 Hi *${user.ownerName}*! 😊`,
        "",
        "Please type your *4-digit PIN* to unlock your account.",
        "_It's the PIN you set when you created your ZURIA account._",
      ].join("\n");
    }

    // PIN digits are never logged — pass only the hash check result
    const result = await verifyPin(session, text, storedPin);
    if (result.ok) {
      const firstName = user.ownerName.split(" ")[0];
      return [
        `✅ *Welcome back, ${firstName}!* 🎉`,
        "",
        `*ZURIA (${bName})* is ready to help you.`,
        "Just tell me what happened:",
        '• "Sold 3 bags of rice for 360 cedis"',
        '• "Ama owes me 200 cedis"',
        '• "balance" — to see today\'s report',
        '• "help" — for everything I can do',
        "",
        "I'll show you each entry to check before anything is saved.",
      ].join("\n");
    }

    if (result.locked) {
      return [
        "🔒 *Too many wrong PINs. Account locked for 1 hour.*",
        "",
        "If it wasn't you, open the ZURIA app right away. 🙏",
      ].join("\n");
    }

    return `❌ Wrong PIN. You have *${result.attemptsLeft}* ${result.attemptsLeft === 1 ? "try" : "tries"} left.`;
  }

  // ── Session expired — need to re-enter PIN ─────────────────────────────
  if (!isSessionActive(session)) {
    await expireSession(fromPhone);
    const firstName = user.ownerName.split(" ")[0];
    return [
      `🔐 *${firstName}*, your session expired. Type your *4-digit PIN* to continue.`,
      "",
      "_For your security, sessions last 24 hours. 🙏_",
    ].join("\n");
  }

  // ── Active session — check for suspicious activity ─────────────────────
  if (isSuspiciousActivity(session, fromPhone)) {
    await expireSession(fromPhone);
    return [
      "⚠️ *We noticed something unusual on your account.*",
      "",
      "For your safety, your session has been reset.",
      "Type your *4-digit PIN* to continue.",
      "",
      "_If this wasn't you, please check who has your phone. 🙏_",
    ].join("\n");
  }

  await stampSenderPhone(fromPhone, fromPhone);

  // ── Explicit lock/logout ─────────────────────────────────────────────────
  if (text.toLowerCase() === "lock" || text.toLowerCase() === "logout") {
    await expireSession(fromPhone);
    return "🔒 *Locked!* Send any message and type your PIN to get back in. Stay safe! 🙏";
  }

  // A bare 4-digit number in an active session is most likely a PIN; never treat it as business data.
  if (looksLikePin(text)) {
    return "🔐 _That looks like a PIN. You're already signed in — tell me what happened in your business, or send *lock* to sign out._";
  }

  const result = await handleTurn(
    { channel: "whatsapp", key: fromPhone, user, business, plan: getEffectivePlan(user), text },
    productionDeps(async () => { await expireSession(fromPhone); }),
  );
  return result.reply;
}
