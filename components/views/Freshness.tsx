"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useSyncExternalStore, useTransition } from "react";
import { lastChange, noteChange } from "@/lib/ui/changes";
import { cacheClears, isRevalidating, judge, refreshLanded, startRefresh, subscribe } from "@/lib/ui/freshness";
import { ACCOUNT_CHANNEL } from "@/lib/ui/account-channel";

// How a signed-in page stays fresh while the router's cache makes navigation instant
// (stale-while-revalidate).
//
// A page can show from the router's memory instead of the server: the top rail's sections are
// rendered ahead (AppLink "warm", kept for staleTimes.static, 5 min), org pages are prefetched with
// their data on intent, a visited page is kept for 30 s (staleTimes.dynamic, next.config.ts), and
// back/forward always restores the kept copy. Each copy shows at once; it is then refreshed in the
// background (router.refresh(): the server renders the page again and it swaps in place) when it
// may be out of date (lib/ui/freshness.ts `judge`):
// - this tab wrote something since its last refresh (a task ticked, a save from the document, any
//   non-GET request: TrackWrites; or a live signal: lib/ui/changes.ts) and the copy is not one
//   just made for it, or
// - the copy was rendered more than 30 s ago (never twice within 10 s: a wrong clock can't loop).
// One refresh at a time for the whole tab (`startRefresh`); while it runs `useRevalidating()` is
// true, and the org page's panel is inert (OrgTabsShell), so nothing old can be pressed.
// router.refresh() also clears the router's cache; the rail renders its sections ahead again at
// most every 30 s (AppLink "warm").
//
// The cache lives in this tab's memory only: never shared between users or tabs, and gone with
// any full page load. Every sign-in ends in one, and signing out does too (the sign-in page reloads
// itself when reached by a client navigation: components/auth/DropRouterMemory.tsx); other tabs
// reload when told the account changed (lib/ui/account-channel.ts).

const WRAPPED = Symbol.for("simon-says.track-writes");

/**
 * Notes every write this tab sends: a non-GET fetch to this site (route handlers and server
 * actions alike), at its start and when it answers. One place, so no save can forget it.
 */
export function TrackWrites() {
  useEffect(() => {
    const w = window as typeof window & { [WRAPPED]?: true };
    if (w[WRAPPED]) return;
    w[WRAPPED] = true;
    // Signed out, or another account, in another tab: this tab's memory belongs to the old one.
    if (typeof BroadcastChannel !== "undefined") new BroadcastChannel(ACCOUNT_CHANNEL).onmessage = () => window.location.reload();
    const original = window.fetch.bind(window);
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
      const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
      const write = method !== "GET" && method !== "HEAD" && url.origin === window.location.origin;
      if (write) noteChange();
      try {
        return await original(input, init);
      } finally {
        if (write) noteChange();
      }
    };
  }, []);
  return null;
}

/** When the document's response arrived, on this tab's clock (the page load's render). */
function documentAt(): number | undefined {
  const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
  return nav ? performance.timeOrigin + nav.responseStart : undefined;
}

/**
 * Rendered by `Fresh` (components/views/Fresh.tsx) on every signed-in page, with an id unique to
 * the server render and its time. Each time a render shows (first arrival, a kept copy, a
 * prefetched one), it is refreshed in the background if it may be out of date (lib/ui/freshness.ts
 * `judge`). While that refresh runs, `useRevalidating()` is true.
 */
export function RefreshIfStale({ renderId, renderedAt }: { renderId: string; renderedAt: number }) {
  const router = useRouter();
  const handled = useRef<string | null>(null);
  const [pending, start] = useTransition();
  useEffect(() => {
    if (handled.current === renderId) return;
    handled.current = renderId;
    const now = Date.now();
    if (judge(renderedAt, now, lastChange(), documentAt()) === "fresh") return;
    if (startRefresh(now)) start(() => router.refresh());
  }, [renderId, renderedAt, router]);
  // The refresh landed (or this page went away with it).
  useEffect(() => {
    if (!pending) refreshLanded();
    return () => refreshLanded();
  }, [pending]);
  return null;
}

/** True while a background refresh runs: what shows may be old (make old actions inert). */
export function useRevalidating(): boolean {
  return useSyncExternalStore(subscribe, isRevalidating, () => false);
}

/** How many refreshes have cleared the router's cache (to reset prefetch bookkeeping). */
export function useCacheClears(): number {
  return useSyncExternalStore(subscribe, cacheClears, () => 0);
}
