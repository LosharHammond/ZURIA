"use client";

export function PrintButton() {
  return (
    <button type="button" onClick={() => window.print()} className="inline-flex h-11 items-center rounded-lg border px-4 font-semibold text-foreground print:hidden">
      Print or save as PDF
    </button>
  );
}
