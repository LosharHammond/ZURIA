"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { Bell, BookOpenCheck, Boxes, Crown, Gift, HandCoins, History, Home, PenLine, UserCircle, WifiOff } from "lucide-react";
import { cn } from "@/lib/utils";
import { useAppStore } from "@/stores/app-store";

const NAV_ITEMS = [
  { href: "/dashboard",     label: "Today",          icon: Home },
  { href: "/transactions",  label: "Record",         icon: PenLine },
  { href: "/books",         label: "Books",          icon: BookOpenCheck },
  { href: "/debts",         label: "Debts & suppliers", icon: HandCoins },
  { href: "/inventory",     label: "Stock",          icon: Boxes },
  { href: "/timeline",      label: "Business story", icon: History },
  { href: "/notifications", label: "Reminders",      icon: Bell },
  { href: "/referrals",     label: "Refer & earn",   icon: Gift },
  { href: "/subscription",  label: "Plan",           icon: Crown },
  { href: "/profile",       label: "Profile",        icon: UserCircle },
];

const BOTTOM_NAV_ITEMS = [
  { href: "/dashboard",    label: "Today",   icon: Home },
  { href: "/transactions", label: "Record",  icon: PenLine },
  { href: "/books",        label: "Books",   icon: BookOpenCheck },
  { href: "/inventory",    label: "Stock",   icon: Boxes },
  { href: "/debts",        label: "Debts",   icon: HandCoins },
];

/** True while a text field has focus, so the bottom bar never covers it on a phone keyboard. */
function useTyping() {
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    const isField = (el: EventTarget | null) =>
      el instanceof HTMLElement && (el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && !["checkbox", "radio", "button", "submit"].includes((el as HTMLInputElement).type)));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onIn = (e: FocusEvent) => {
      clearTimeout(timer);
      if (isField(e.target)) setTyping(true);
      else timer = setTimeout(() => setTyping(isField(document.activeElement)), 400);
    };
    // Bring the bar back only after the tap that moved focus has finished,
    // so it never appears under the finger and swallows that tap.
    const onOut = () => { clearTimeout(timer); timer = setTimeout(() => setTyping(isField(document.activeElement)), 400); };
    document.addEventListener("focusin", onIn);
    document.addEventListener("focusout", onOut);
    return () => { clearTimeout(timer); document.removeEventListener("focusin", onIn); document.removeEventListener("focusout", onOut); };
  }, []);
  return typing;
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const business = useAppStore((s) => s.business);
  const offline = useAppStore((s) => s.offline);
  const typing = useTyping();
  const isActive = (href: string) => pathname === href || pathname.startsWith(href + "/");

  return (
    <div className="min-h-screen bg-background">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[60] focus:rounded-lg focus:bg-card focus:px-4 focus:py-2 focus:shadow-panel">
        Skip to content
      </a>

      <aside className="fixed inset-y-0 left-0 z-40 hidden w-60 flex-col border-r bg-card md:flex">
        <Link href="/dashboard" className="flex h-16 items-center gap-3 border-b px-4">
          <Image src="/icon.svg" alt="" width={32} height={32} className="rounded-lg" unoptimized />
          <span className="min-w-0">
            <span className="block font-display text-base font-extrabold tracking-tight">ZURIA</span>
            <span className="block truncate text-xs text-muted-foreground">{business?.name ?? "Your shop book"}</span>
          </span>
        </Link>
        <nav aria-label="Main" className="flex flex-1 flex-col gap-0.5 overflow-y-auto p-3">
          {NAV_ITEMS.map(({ href, label, icon: Icon }) => (
            <Link key={href} href={href} aria-current={isActive(href) ? "page" : undefined}
              className={cn("flex min-h-11 items-center gap-3 rounded-lg px-3 text-sm font-medium",
                isActive(href) ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground")}>
              <Icon className="h-5 w-5 shrink-0" aria-hidden />
              {label}
            </Link>
          ))}
        </nav>
        {offline && (
          <p className="m-3 flex items-center gap-2 rounded-lg bg-amber-100 px-3 py-2 text-xs font-medium text-amber-900">
            <WifiOff className="h-4 w-4" aria-hidden /> Offline — connect to save entries
          </p>
        )}
      </aside>

      <div className="flex min-h-screen flex-col md:pl-60">
        <header className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b bg-card/95 px-4 md:hidden">
          <Image src="/icon.svg" alt="" width={28} height={28} className="rounded-md" unoptimized />
          <span className="min-w-0 flex-1 truncate font-display font-bold">{business?.name ?? "ZURIA"}</span>
          {offline && <span className="flex items-center gap-1 rounded-md bg-amber-100 px-2 py-1 text-xs font-medium text-amber-900"><WifiOff className="h-3.5 w-3.5" aria-hidden /> Offline</span>}
          <Link href="/notifications" aria-label="Reminders" className="flex h-11 w-11 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted">
            <Bell className="h-5 w-5" aria-hidden />
          </Link>
          <Link href="/profile" aria-label="Profile and settings" className="flex h-11 w-11 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted">
            <UserCircle className="h-5 w-5" aria-hidden />
          </Link>
        </header>
        <main id="main" className="flex-1 px-4 py-5 md:px-8 md:py-8">
          <div className="mx-auto max-w-3xl pb-24 md:pb-0">{children}</div>
        </main>
      </div>

      <nav aria-label="Main" className={cn("fixed inset-x-0 bottom-0 z-50 border-t bg-card md:hidden", typing && "hidden")}>
        <div className="flex">
          {BOTTOM_NAV_ITEMS.map(({ href, label, icon: Icon }) => {
            const active = isActive(href);
            return (
              <Link key={href} href={href} aria-current={active ? "page" : undefined}
                className={cn("flex min-h-14 flex-1 flex-col items-center justify-center gap-1 text-[11px] font-medium",
                  active ? "text-primary" : "text-muted-foreground")}>
                <Icon className={cn("h-5 w-5", active && "stroke-[2.5]")} aria-hidden />
                {label}
              </Link>
            );
          })}
        </div>
        <div style={{ height: "env(safe-area-inset-bottom, 0px)" }} />
      </nav>
    </div>
  );
}
