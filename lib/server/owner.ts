/**
 * Shared guard for owner-only APIs: a valid Firebase ID token whose uid is
 * the business's `ownerId` (the field registered businesses use).
 */

import { NextResponse } from "next/server";
import { getAdminDb, verifyIdToken } from "@/lib/firebase/admin";
import { collections } from "@/lib/firebase/collections";
import { getEffectivePlan } from "@/lib/subscription";
import type { AppUser, Business, SubscriptionPlan } from "@/types/domain";

export interface OwnerContext { uid: string; business: Business; user: AppUser; plan: SubscriptionPlan }

export const noStore = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function requireOwner(req: Request, businessId: string | null): Promise<OwnerContext | NextResponse> {
  const decoded = await verifyIdToken(req.headers.get("Authorization"));
  if (!decoded) return noStore({ error: "Please sign in again." }, 401);
  if (!businessId || !/^[^/]{1,120}$/.test(businessId)) return noStore({ error: "Business not specified." }, 400);
  const db = getAdminDb();
  const [biz, user] = await Promise.all([
    db.collection(collections.businesses).doc(businessId).get(),
    db.collection(collections.users).doc(decoded.uid).get(),
  ]);
  const business = biz.data() as Business | undefined;
  if (!biz.exists || business?.ownerId !== decoded.uid) return noStore({ error: "This business is not available for your account." }, 403);
  const appUser = { ...(user.data() as AppUser), id: decoded.uid };
  return { uid: decoded.uid, business: { ...business, id: biz.id }, user: appUser, plan: getEffectivePlan(appUser) };
}
