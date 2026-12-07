import { POST } from "@/app/api/transactions/entry/route";
import { verifyIdToken, getAdminDb } from "@/lib/firebase/admin";
import { interpretEntry } from "@/lib/transactions/interpret-entry";
import { saveEntry } from "@/lib/transactions/save-entry";
import type { Business } from "@/types/domain";

jest.mock("@/lib/firebase/admin", () => ({ verifyIdToken: jest.fn(), getAdminDb: jest.fn() }));
jest.mock("@/lib/rate-limit", () => ({ rateLimit: () => ({ allowed: true }) }));
jest.mock("@/lib/transactions/interpret-entry", () => ({ interpretEntry: jest.fn() }));
jest.mock("@/lib/transactions/save-entry", () => ({ saveEntry: jest.fn(), EntryError: class EntryError extends Error {} }));
const request = (body: unknown) => new Request("http://localhost/api/transactions/entry", {
  method: "POST", headers: { Authorization: "Bearer test" }, body: JSON.stringify(body),
});
beforeEach(() => {
  jest.clearAllMocks();
  (verifyIdToken as jest.Mock).mockResolvedValue({ uid: "owner" });
  const business = { ownerId: "owner" } satisfies Pick<Business, "ownerId">;
  (getAdminDb as jest.Mock).mockReturnValue({ collection: () => ({ doc: () => ({ get: async () => ({ exists: true, data: () => business }) }) }) });
});
test("unauthenticated requests never call Groq or write records", async () => {
  (verifyIdToken as jest.Mock).mockResolvedValue(null);
  expect((await POST(request({ mode: "review", businessId: "shop", text: "sold soap 34" }))).status).toBe(401);
  expect(interpretEntry).not.toHaveBeenCalled(); expect(saveEntry).not.toHaveBeenCalled();
});
test("a different business owner cannot interpret or save", async () => {
  (verifyIdToken as jest.Mock).mockResolvedValue({ uid: "stranger" });
  expect((await POST(request({ mode: "review", businessId: "shop", text: "sold soap 34" }))).status).toBe(403);
  expect(interpretEntry).not.toHaveBeenCalled(); expect(saveEntry).not.toHaveBeenCalled();
});
test("review returns proposed actions and never writes", async () => {
  (interpretEntry as jest.Mock).mockResolvedValue({ actions: [], questions: ["What was sold?"] });
  const response = await POST(request({ mode: "review", businessId: "shop", text: "sold" }));
  expect(response.status).toBe(200);
  expect((await response.json()).plan.questions).toEqual(["What was sold?"]);
  expect(saveEntry).not.toHaveBeenCalled();
});

test("a misleading userId field cannot grant business access", async () => {
  (getAdminDb as jest.Mock).mockReturnValue({ collection: () => ({ doc: () => ({ get: async () => ({ exists: true, data: () => ({ ownerId: "someone-else", userId: "owner" }) }) }) }) });
  expect((await POST(request({ mode: "review", businessId: "shop", text: "sold soap 34" }))).status).toBe(403);
  expect(interpretEntry).not.toHaveBeenCalled();
  expect(saveEntry).not.toHaveBeenCalled();
});
test("malformed or overlong input cannot reach the model or database writer", async () => {
  expect((await POST(request({ mode: "review", businessId: "../other", text: "sold soap 34" }))).status).toBe(400);
  expect((await POST(request({ mode: "review", businessId: "shop", text: "x".repeat(501) }))).status).toBe(400);
  expect(interpretEntry).not.toHaveBeenCalled(); expect(saveEntry).not.toHaveBeenCalled();
});
test("review outages leave the entry unsaved", async () => {
  (interpretEntry as jest.Mock).mockRejectedValue(new Error("quota"));
  const response = await POST(request({ mode: "review", businessId: "shop", text: "sold soap 34" }));
  expect(response.status).toBe(503);
  expect((await response.json()).error).toMatch(/Nothing was saved/);
  expect(saveEntry).not.toHaveBeenCalled();
});
