"use client";

import { useState } from "react";
import { Check, ChevronDown, Copy, MessageCircle, Send } from "lucide-react";
import { cn } from "@/lib/utils";

const TELEGRAM_BOT   = process.env.NEXT_PUBLIC_TELEGRAM_BOT_USERNAME ?? "ZuriaBot";
const SANDBOX_NUMBER = "+14155238886";
const SANDBOX_CODE   = "join contrast-pull";
const SANDBOX_LINK   = `https://wa.me/14155238886?text=${encodeURIComponent(SANDBOX_CODE)}`;

/**
 * How to record from a chat app. Telegram is the main chat channel.
 * WhatsApp runs on Twilio's test service (sandbox): it works, but each phone
 * must join first and re-join after 72 hours without messages.
 */
export function ChatChannels({ className }: { className?: string }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const copy = (value: string, key: string) => {
    navigator.clipboard?.writeText(value).then(() => { setCopied(key); setTimeout(() => setCopied(null), 2000); }).catch(() => {});
  };
  return (
    <section aria-labelledby="chat-channels-h" className={cn("rounded-xl border bg-card p-4", className)}>
      <h2 id="chat-channels-h" className="font-display text-lg font-bold">Record from your chat app</h2>
      <p className="mt-1 text-sm text-muted-foreground">Send the same messages on Telegram or WhatsApp. ZURIA asks the same questions and shows you each entry before saving.</p>
      <div className="mt-3 flex flex-col gap-2 sm:flex-row">
        <a href={`https://t.me/${TELEGRAM_BOT}`} target="_blank" rel="noopener noreferrer"
          className="inline-flex h-11 items-center justify-center gap-2 rounded-lg bg-primary px-4 font-semibold text-primary-foreground">
          <Send className="h-4 w-4" aria-hidden /> Open Telegram
        </a>
        <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open}
          className="inline-flex h-11 items-center justify-center gap-2 rounded-lg border px-4 font-semibold">
          <MessageCircle className="h-4 w-4" aria-hidden /> WhatsApp (test service)
          <ChevronDown className={cn("h-4 w-4 transition-transform", open && "rotate-180")} aria-hidden />
        </button>
      </div>
      {open && (
        <div className="mt-3 rounded-lg bg-muted p-3 text-sm">
          <p>WhatsApp currently runs on Twilio&apos;s test service. Join once from your phone:</p>
          <ol className="mt-2 list-decimal space-y-2 pl-5">
            <li className="break-words">
              Message <strong className="tabular">{SANDBOX_NUMBER}</strong>
              <button type="button" onClick={() => copy(SANDBOX_NUMBER, "n")} className="ml-2 inline-flex h-9 items-center gap-1 rounded-md border bg-card px-2 text-xs" aria-label="Copy number">
                {copied === "n" ? <Check className="h-3 w-3" aria-hidden /> : <Copy className="h-3 w-3" aria-hidden />} {copied === "n" ? "Copied" : "Copy"}
              </button>
            </li>
            <li className="break-words">
              Send <strong>{SANDBOX_CODE}</strong>
              <button type="button" onClick={() => copy(SANDBOX_CODE, "c")} className="ml-2 inline-flex h-9 items-center gap-1 rounded-md border bg-card px-2 text-xs" aria-label="Copy join code">
                {copied === "c" ? <Check className="h-3 w-3" aria-hidden /> : <Copy className="h-3 w-3" aria-hidden />} {copied === "c" ? "Copied" : "Copy"}
              </button>
            </li>
            <li>Then send your PIN and start recording.</li>
          </ol>
          <a href={SANDBOX_LINK} target="_blank" rel="noopener noreferrer" className="mt-3 inline-flex h-11 items-center font-semibold text-primary underline underline-offset-4">Open WhatsApp with the join message</a>
          <p className="mt-2 text-xs text-muted-foreground">If WhatsApp stops replying after 72 hours without messages, send the join message again.</p>
        </div>
      )}
    </section>
  );
}
