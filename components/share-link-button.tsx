"use client";

import { useState } from "react";
import { Check, Copy, FileText, Loader2, MessageCircle } from "lucide-react";
import { useOwnerApi, ApiError } from "@/hooks/use-owner-api";

type Target = { kind: "receipt"; transactionId: string } | { kind: "statement"; name: string; party: "customer" | "supplier" };

/** Creates a signed link to a receipt or statement and offers WhatsApp share or copy. */
export function ShareLinkButton({ target, label, message }: { target: Target; label: string; message: string }) {
  const api = useOwnerApi();
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function create() {
    setBusy(true); setError(null);
    try { setUrl((await api.sendJson<{ url: string }>("/api/share", "POST", target)).url); }
    catch (e) { setError(e instanceof ApiError ? e.message : "Couldn't create the link."); }
    finally { setBusy(false); }
  }

  if (!url) {
    return (
      <span className="inline-flex flex-col">
        <button type="button" onClick={create} disabled={busy} className="inline-flex h-11 items-center gap-2 rounded-lg border bg-card px-3 text-sm font-semibold disabled:opacity-60">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <FileText className="h-4 w-4" aria-hidden />} {label}
        </button>
        {error && <span role="alert" className="mt-1 text-xs text-destructive">{error}</span>}
      </span>
    );
  }
  return (
    <span className="inline-flex flex-wrap gap-2">
      <a href={`https://wa.me/?text=${encodeURIComponent(`${message} ${url}`)}`} target="_blank" rel="noopener noreferrer"
        className="inline-flex h-11 items-center gap-2 rounded-lg bg-primary px-3 text-sm font-semibold text-primary-foreground">
        <MessageCircle className="h-4 w-4" aria-hidden /> Send on WhatsApp
      </a>
      <button type="button" onClick={() => navigator.clipboard?.writeText(url).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); })}
        className="inline-flex h-11 items-center gap-2 rounded-lg border bg-card px-3 text-sm font-semibold">
        {copied ? <Check className="h-4 w-4" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />} {copied ? "Copied" : "Copy link"}
      </button>
      <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex h-11 items-center px-2 text-sm font-medium text-primary underline">Open</a>
    </span>
  );
}
