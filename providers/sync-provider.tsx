"use client";

import { useEffect } from "react";
import { useAppStore } from "@/stores/app-store";

/** Tracks connectivity. Entries are never saved in the background. */
export function SyncProvider({ children }: { children: React.ReactNode }) {
  const setOffline = useAppStore((s) => s.setOffline);
  useEffect(() => {
    const update = () => setOffline(!navigator.onLine);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, [setOffline]);
  return <>{children}</>;
}
