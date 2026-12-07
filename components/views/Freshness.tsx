"use client";

import { useRouter } from "next/navigation";
import { startTransition, useEffect, useRef } from "react";
import { lastChange, noteChange } from "@/lib/ui/changes";
import { isStale, noteRefresh, renderedLocally } from "@/lib/ui/freshness";

// How a signed-in page stays fresh while the router's cache makes navigation instant
// (stale-while-revalidate).
//
// A page can show from the router's memory instead of the server: the top rail's sections are
// rendered ahead (AppLink "warm", kept for staleTimes.static, 30 min), links are prefetched with
// their data on hover (AppLink "intent"), a visited page is kept for 30 s (staleTimes.dynamic,
// next.config.ts), and back/forward always restores the kept copy. Each copy shows at once; it is
// then refreshed in the background (router.refresh(): the server renders the page again and it
// swaps in place) when it may be out of date:
// - this tab wrote something after the copy was rendered (a task ticked, a save from the
//   document, any non-GET request: TrackWrites), or a live signal said something changed
//   (realtime, lib/ui/changes.ts), or
// - the copy was rendered more than STALE_MS ago.
// router.refresh() also clears the router's cache; the rail's links then render ahead again.
// Changes other people make show within STALE_MS of the copy, as with a page left open.
//
// The cache lives in this tab's memory only: never shared between users or tabs, and gone with
// any full page load. Every sign-in ends in one, and signing out does too (the sign-in page reloads
// itself when reached by a client navigation: components/auth/DropRouterMemory.tsx).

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

/**
 * Rendered by `Fresh` (components/views/Fresh.tsx) on every signed-in page, with an id unique to
 * the server render and its time. Each time a render shows (first arrival, a kept copy, a
 * prefetched one), it is refreshed in the background if it may be out of date (see the top of
 * this file). A fresh render shows within a moment of being made: nothing to do.
 */
export function RefreshIfStale({ renderId, renderedAt }: { renderId: string; renderedAt: number }) {
  const router = useRouter();
  const handled = useRef<string | null>(null);
  useEffect(() => {
    if (handled.current === renderId) return;
    handled.current = renderId;
    const now = Date.now();
    if (!isStale(renderedLocally(renderedAt, now), now, lastChange())) return;
    noteRefresh(now);
    startTransition(() => router.refresh());
  }, [renderId, renderedAt, router]);
  return null;
}
