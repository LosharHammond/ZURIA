/**
 * Signed, expiring links for receipts and statements that a business owner
 * shares with a customer or supplier. The token names exactly one receipt or
 * one statement; it grants nothing else.
 */

import { createHmac, timingSafeEqual } from "node:crypto";

export type SharePayload =
  | { k: "receipt"; b: string; t: string; exp: number }
  | { k: "statement"; b: string; n: string; p: "customer" | "supplier"; exp: number };

const TTL_DAYS = 90;

function secret(): string {
  const s = process.env.AUTH_SESSION_SECRET;
  if (s) return s;
  if (process.env.NODE_ENV === "production") throw new Error("AUTH_SESSION_SECRET is required in production.");
  return "development-only-zuria-session-secret";
}

const sign = (data: string) => createHmac("sha256", `share:${secret()}`).update(data).digest("base64url");

type Unsigned = { k: "receipt"; b: string; t: string } | { k: "statement"; b: string; n: string; p: "customer" | "supplier" };

export function createShareToken(payload: Unsigned, now = Date.now()): string {
  const data = Buffer.from(JSON.stringify({ ...payload, exp: Math.floor(now / 1000) + TTL_DAYS * 86_400 })).toString("base64url");
  return `${data}.${sign(data)}`;
}

export function readShareToken(token: string, now = Date.now()): SharePayload | null {
  const [data, sig] = token.split(".");
  if (!data || !sig) return null;
  const expected = Buffer.from(sign(data));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const payload = JSON.parse(Buffer.from(data, "base64url").toString()) as SharePayload;
    if (typeof payload.exp !== "number" || payload.exp * 1000 < now) return null;
    return payload;
  } catch {
    return null;
  }
}
