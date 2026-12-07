import { notFound } from "next/navigation";
import { Preview } from "./preview";

/**
 * Development-only visual check of the signed-in screens with sample data
 * and a simulated server. Returns 404 in production unless
 * ZURIA_UI_PREVIEW=1 is set explicitly.
 */
export const dynamic = "force-dynamic";

export default function UiPreviewPage() {
  if (process.env.NODE_ENV === "production" && process.env.ZURIA_UI_PREVIEW !== "1") notFound();
  return <Preview />;
}
