"use client";

import { useCallback } from "react";
import { useAuth } from "@/providers/auth-provider";
import { useAppStore } from "@/stores/app-store";

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) { super(message); }
}

/** Authenticated calls to owner-only APIs for the current business. */
export function useOwnerApi() {
  const { firebaseUser } = useAuth();
  const businessId = useAppStore((s) => s.business?.id);

  const request = useCallback(async (path: string, init: RequestInit = {}): Promise<Response> => {
    if (typeof navigator !== "undefined" && !navigator.onLine) throw new ApiError("You're offline. Connect and try again.", 0);
    if (!firebaseUser || !businessId) throw new ApiError("Please sign in again.", 401);
    const token = await firebaseUser.getIdToken();
    const res = await fetch(path, { ...init, headers: { ...(init.headers ?? {}), Authorization: `Bearer ${token}`, ...(init.body ? { "Content-Type": "application/json" } : {}) } });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new ApiError(data.error ?? "Something went wrong. Try again.", res.status, data.code);
    }
    return res;
  }, [firebaseUser, businessId]);

  const getJson = useCallback(async <T,>(path: string, params: Record<string, string> = {}): Promise<T> => {
    const qs = new URLSearchParams({ businessId: businessId ?? "", ...params });
    return (await request(`${path}?${qs}`)).json() as Promise<T>;
  }, [request, businessId]);

  const sendJson = useCallback(async <T,>(path: string, method: "POST" | "PUT" | "PATCH", body: Record<string, unknown>): Promise<T> => {
    return (await request(path, { method, body: JSON.stringify({ ...body, businessId }) })).json() as Promise<T>;
  }, [request, businessId]);

  /** Download a CSV export as a file. */
  const download = useCallback(async (path: string, params: Record<string, string>, filename: string) => {
    const qs = new URLSearchParams({ businessId: businessId ?? "", ...params, format: "csv" });
    const blob = await (await request(`${path}?${qs}`)).blob();
    const url = URL.createObjectURL(blob);
    const a = Object.assign(document.createElement("a"), { href: url, download: filename });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [request, businessId]);

  return { getJson, sendJson, download, ready: !!firebaseUser && !!businessId };
}
