import { NextResponse } from "next/server";
import { z } from "zod";
import { verifyIdToken, getAdminDb } from "@/lib/firebase/admin";
import { collections } from "@/lib/firebase/collections";
import { rateLimit } from "@/lib/rate-limit";
import { entryPlanSchema } from "@/lib/transactions/entry-plan";
import { interpretEntry } from "@/lib/transactions/interpret-entry";
import { EntryError, saveEntry } from "@/lib/transactions/save-entry";

const requestSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("review"), businessId: z.string().min(1).max(120).regex(/^[^/]+$/), text: z.string().trim().min(1).max(500) }),
  z.object({ mode: z.literal("save"), businessId: z.string().min(1).max(120).regex(/^[^/]+$/), text: z.string().trim().min(1).max(500), requestId: z.string().uuid(), plan: entryPlanSchema }),
]);

export async function POST(req: Request) {
  const decoded = await verifyIdToken(req.headers.get("Authorization"));
  if (!decoded) return NextResponse.json({ error: "Please sign in again." }, { status: 401 });
  if (!rateLimit(`entry:${decoded.uid}`, 20, 60_000).allowed) return NextResponse.json({ error: "Please wait a moment before trying again. Nothing was saved." }, { status: 429 });
  let body: z.infer<typeof requestSchema>;
  try {
    const raw = await req.text();
    if (raw.length > 20_000) throw new Error("Too large");
    body = requestSchema.parse(JSON.parse(raw));
  } catch { return NextResponse.json({ error: "Please check your entry and review it again." }, { status: 400 }); }
  try {
    const business = await getAdminDb().collection(collections.businesses).doc(body.businessId).get();
    if (!business.exists || business.data()?.ownerId !== decoded.uid) return NextResponse.json({ error: "Business not found." }, { status: 403 });
    if (body.mode === "review") {
      const plan = await interpretEntry(body.text);
      return NextResponse.json({ plan }, { headers: { "Cache-Control": "no-store" } });
    }
    const result = await saveEntry({ ...body, uid: decoded.uid });
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof EntryError) return NextResponse.json({ error: error.message }, { status: 400 });
    if (body.mode === "review") return NextResponse.json({ error: "Couldn't review that entry. Please try again. Nothing was saved." }, { status: 503 });
    return NextResponse.json({ error: "Couldn't confirm the save. Retry this entry to check it safely." }, { status: 503 });
  }
}
