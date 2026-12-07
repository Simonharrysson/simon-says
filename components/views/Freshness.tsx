"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useSyncExternalStore, useTransition } from "react";
import { lastChange, noteChange } from "@/lib/ui/changes";
import { cacheClears, isRevalidating, judge, noteScheduled, noteShown, refreshLanded, SETTLE_MS, startRefresh, subscribe } from "@/lib/ui/freshness";
import { whenIdle } from "@/lib/ui/warm";
import { holdAccount } from "@/lib/ui/account-channel";

// How a signed-in page stays fresh while the router's cache makes navigation instant
// (stale-while-revalidate).
//
// A page can show from the router's memory instead of the server: the top rail's sections are
// rendered ahead (AppLink "warm", kept for staleTimes.static, 5 min), so are the user's most
// recently opened orgs' Möten (AppNav, at most once per 5 min each), any other org page is
// prefetched with its data on intent, a visited page is kept for 30 s (staleTimes.dynamic, next.config.ts), and
// back/forward always restores the kept copy. Each copy shows at once; it is then refreshed in the
// background (router.refresh(): the server renders the page again and it swaps in place) when it
// may be out of date (lib/ui/freshness.ts `judge`):
// - this tab wrote something since its last refresh (a task ticked, a save from the document, any
//   non-GET request: TrackWrites; or a live signal: lib/ui/changes.ts) and the copy is not one
//   just made for it, or
// - the copy was rendered more than 30 s ago (never twice within 10 s: a wrong clock can't loop).
// An old copy of a page with live meeting state (the org page: `Fresh live`) is refreshed as it
// shows; any other waits until it has stayed on screen a moment (SETTLE_MS), so switching quickly
// never refreshes the pages passed through. One refresh at a time for the whole tab (`startRefresh`), and the age rule rests 10 s
// after each. While it runs `useRevalidating()` is true, and the org page holds its live meeting
// controls (Starta, Fortsätt, Avsluta: LiveGate in OrgTabsShell), so nothing old about a meeting
// can be pressed; the rest of the page, links included, stays usable.
// router.refresh() also clears the router's cache; the rail renders its sections ahead again at
// most every 30 s, and as soon as those 30 s end (AppLink "warm"), and the org on screen's Möten
// likewise; the other orgs wait for their 5 min.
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
export function TrackWrites({ accountId }: { accountId: string }) {
  // Signed out, or another account, in another tab: this tab's memory belongs to the old one.
  useEffect(() => holdAccount(accountId, () => window.location.reload()), [accountId]);
  useEffect(() => {
    const w = window as typeof window & { [WRAPPED]?: true };
    if (w[WRAPPED]) return;
    w[WRAPPED] = true;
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
export function RefreshIfStale({ renderId, renderedAt, live = false }: { renderId: string; renderedAt: number; live?: boolean }) {
  const handled = useRef<string | null>(null);
  const refresh = useBackgroundRefresh();
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  useEffect(() => {
    if (handled.current === renderId) return;
    handled.current = renderId;
    noteShown(window.location.pathname + window.location.search, renderId);
    const verdict = judge(renderedAt, Date.now(), lastChange(), documentAt());
    if (verdict === "fresh") return;
    // A page with live meeting state (the org page), older than 30 s: refreshed as it shows. It may
    // show a meeting that has ended meanwhile, and until its fresh render lands only the controls
    // that act on live state are held (LiveGate); everything else, navigation included, works at
    // once. Any other page waits to settle like a copy made before a write: refreshing every old
    // copy passed through while switching quickly (Hem, Privat) would clear the router's cache
    // under the next clicks.
    if (verdict === "refresh-now" && live) {
      refreshRef.current();
      return;
    }
    // Otherwise only once it has stayed on screen for SETTLE_MS, in idle time. A copy left sooner
    // (switching quickly) never refreshes; the next one shown
    // is judged in its turn. (A refresh clears the router's cache and competes with the click after
    // it, so refreshing every copy in passing made switching wait on the server.) Meanwhile it
    // counts as revalidating (useRevalidating): live controls are held at once, and nothing is
    // rendered ahead alongside the coming refresh.
    noteScheduled(true);
    let cancelIdle = () => {};
    let started = false;
    const timer = setTimeout(
      () =>
        (cancelIdle = whenIdle(() => {
          started = true;
          refreshRef.current();
        })),
      SETTLE_MS,
    );
    return () => {
      clearTimeout(timer);
      cancelIdle();
      if (!started) noteScheduled(false);
      // Left before it refreshed: shown again, it is judged again.
      if (handled.current === renderId) handled.current = null;
    };
  }, [renderId, renderedAt]);
  return null;
}

/**
 * The tab's one background refresh (lib/ui/freshness.ts `startRefresh`): a second ask while one
 * starts is dropped. Marks it landed when the router's refresh settles, or when the component
 * that started it goes away.
 */
export function useBackgroundRefresh(): () => void {
  const router = useRouter();
  const [pending, start] = useTransition();
  /** The refresh this component started (0: none). */
  const mine = useRef(0);
  useEffect(() => {
    if (!pending && mine.current) {
      refreshLanded(mine.current);
      mine.current = 0;
    }
  }, [pending]);
  useEffect(
    () => () => {
      if (mine.current) refreshLanded(mine.current);
    },
    [],
  );
  return useCallback(() => {
    const token = startRefresh(Date.now());
    // One started within a second (another component asked first): that one answers this.
    if (!token) return noteScheduled(false);
    mine.current = token;
    start(() => router.refresh());
  }, [router]);
}

/** True while a background refresh waits to start or runs: what shows may be old (make old actions inert). */
export function useRevalidating(): boolean {
  return useSyncExternalStore(subscribe, isRevalidating, () => false);
}

/** How many refreshes have cleared the router's cache (to reset prefetch bookkeeping). */
export function useCacheClears(): number {
  return useSyncExternalStore(subscribe, cacheClears, () => 0);
}
