"use client";

/**
 * Per-user offline read cache. Public static assets are handled by sw.js;
 * tenant data is deliberately NOT cached in the service worker. Here we
 * persist the React Query cache for the signed-in user only, so previously
 * viewed people, events, reports, etc. remain readable with no connection.
 * On reconnect the normal stale-while-revalidate flow refreshes everything.
 */
import { useEffect, useState } from "react";
import type { QueryClient } from "@tanstack/react-query";

const PREFIX = "chms:offline:";
const MAX_QUERIES = 60;
const MAX_BYTES = 1_500_000;

type CachedQuery = { queryKey: readonly unknown[]; data: unknown; dataUpdatedAt: number };

export function useOfflineCache(qc: QueryClient, userId?: string) {
  useEffect(() => {
    if (!userId) return;
    const key = `${PREFIX}${userId}`;
    try {
      const raw = localStorage.getItem(key);
      if (raw) {
        const saved = JSON.parse(raw) as CachedQuery[];
        for (const q of saved) {
          if (Array.isArray(q.queryKey) && q.data !== undefined) {
            qc.setQueryData(q.queryKey, q.data, { updatedAt: q.dataUpdatedAt });
          }
        }
      }
    } catch {
      /* corrupt or unavailable storage — start fresh */
    }

    let timer: number | null = null;
    const flush = () => {
      if (timer) { window.clearTimeout(timer); timer = null; }
      try {
        const entries: CachedQuery[] = qc.getQueryCache().getAll()
          .filter((q) => q.state.status === "success" && q.state.data !== undefined && q.queryKey[0] !== "calendar")
          .slice(0, MAX_QUERIES)
          .map((q) => ({
            queryKey: q.queryKey,
            data: q.state.data,
            dataUpdatedAt: q.state.dataUpdatedAt,
          }));
        let value = JSON.stringify(entries);
        while (value.length > MAX_BYTES && entries.length > 1) {
          entries.pop();
          value = JSON.stringify(entries);
        }
        localStorage.setItem(key, value);
      } catch {
        /* quota or private mode — ignore */
      }
    };
    const schedule = () => {
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(flush, 2500);
    };
    const unsubscribe = qc.getQueryCache().subscribe(schedule);
    return () => { unsubscribe(); flush(); };
  }, [qc, userId]);
}

/** Small connectivity chip shown when the device is offline. */
export function OfflineBadge() {
  const [online, setOnline] = useState(() => typeof navigator === "undefined" || navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => { window.removeEventListener("online", on); window.removeEventListener("offline", off); };
  }, []);
  if (online) return null;
  return (
    <div className="mx-3 mb-2 rounded-lg border border-warning/30 bg-warning-bg px-3 py-2 text-center text-xs font-medium text-warning no-print" role="status">
      You&apos;re offline — showing the last data saved on this device. New changes will sync when you reconnect.
    </div>
  );
}
