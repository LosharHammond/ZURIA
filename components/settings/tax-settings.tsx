"use client";

import { useId, useState } from "react";
import { Loader2 } from "lucide-react";
import { useOwnerApi, ApiError } from "@/hooks/use-owner-api";
import { useAppStore } from "@/stores/app-store";
import type { Business } from "@/types/domain";

/** Ghana from 1 January 2026 (VAT Act, 2025 — Act 1151): 15% VAT + 2.5% NHIL + 2.5% GETFund on one base. */
const GHANA_VAT = { ratePercent: 20, label: "VAT, NHIL and GETFund" };

export function TaxSettings() {
  const business = useAppStore((s) => s.business);
  const api = useOwnerApi();
  const regId = useId(), rateId = useId(), phoneId = useId(), tinId = useId();
  const [registered, setRegistered] = useState(business?.tax?.registered ?? false);
  const [rate, setRate] = useState(String(business?.tax?.ratePercent ?? GHANA_VAT.ratePercent));
  const [phone, setPhone] = useState(business?.phone ?? "");
  const [taxId, setTaxId] = useState(business?.taxId ?? "");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  async function save() {
    const ratePercent = Number(rate);
    if (!Number.isFinite(ratePercent) || ratePercent < 0 || ratePercent > 50) { setMessage({ ok: false, text: "Enter a rate between 0 and 50." }); return; }
    setBusy(true); setMessage(null);
    try {
      const res = await api.sendJson<{ business: Business }>("/api/business/settings", "PUT", {
        tax: { registered, ratePercent, label: business?.tax?.label ?? GHANA_VAT.label }, phone, taxId,
      });
      if (business) useAppStore.getState().setBusiness({ ...business, ...res.business });
      setMessage({ ok: true, text: "Saved. New entries use these settings; earlier entries keep theirs." });
    } catch (e) { setMessage({ ok: false, text: e instanceof ApiError ? e.message : "Couldn't save." }); }
    finally { setBusy(false); }
  }

  return (
    <section id="tax" aria-labelledby="tax-h" className="scroll-mt-20 rounded-xl border bg-card p-4">
      <h2 id="tax-h" className="font-display text-lg font-bold">Tax and receipt details</h2>
      <div className="mt-3 space-y-4">
        <label htmlFor={regId} className="flex min-h-11 items-center gap-3">
          <input id={regId} type="checkbox" checked={registered} onChange={(e) => setRegistered(e.target.checked)} className="h-5 w-5 accent-[hsl(var(--primary))]" />
          <span className="text-sm font-medium">This business is VAT-registered</span>
        </label>
        {registered && (
          <div>
            <label htmlFor={rateId} className="text-sm font-medium">Total rate (%)</label>
            <input id={rateId} inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} className="mt-1 h-11 w-full max-w-[10rem] rounded-lg border border-input bg-card px-3 text-base" />
            <p className="mt-1 text-xs text-muted-foreground">
              Ghana&apos;s rate from 1 January 2026 is 20% (15% VAT plus 2.5% NHIL and 2.5% GETFund on the same amount). Check with GRA or your accountant for your business. ZURIA treats sale amounts as including tax and shows the tax part separately.
            </p>
          </div>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor={phoneId} className="text-sm font-medium">Phone on receipts</label>
            <input id={phoneId} value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" className="mt-1 h-11 w-full rounded-lg border border-input bg-card px-3 text-base" />
          </div>
          <div>
            <label htmlFor={tinId} className="text-sm font-medium">Tax ID (TIN / Ghana Card), optional</label>
            <input id={tinId} value={taxId} onChange={(e) => setTaxId(e.target.value)} className="mt-1 h-11 w-full rounded-lg border border-input bg-card px-3 text-base" />
          </div>
        </div>
        <button type="button" onClick={save} disabled={busy} className="inline-flex h-11 items-center gap-2 rounded-lg bg-primary px-4 font-semibold text-primary-foreground disabled:opacity-60">
          {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />} Save tax and receipt details
        </button>
        {message && <p role={message.ok ? "status" : "alert"} className={`text-sm ${message.ok ? "text-muted-foreground" : "text-destructive"}`}>{message.text}</p>}
      </div>
    </section>
  );
}
