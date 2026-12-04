"use client";

import { useRouter } from "next/navigation";
import { startTransition, useEffect, useRef } from "react";
import { lastChange, noteChange } from "@/lib/ui/changes";

// How a signed-in page stays fresh while the router's cache makes navigation instant.
//
// next.config.ts keeps a visited page for 30 s (`staleTimes.dynamic`), and back/forward always
// restores the kept copy. A kept copy may be old, but refreshing it is not free: router.refresh()
// throws away the WHOLE client cache (every kept page), so refreshing on every arrival would make
// the next click slow again. So a kept copy is refreshed in the background only when it may really
// be out of date:
// - this tab wrote something since the copy was rendered (a task ticked, a save from the document,
//   any non-GET request: TrackWrites), or a live signal said something changed (realtime,
//   lib/ui/changes.ts), or
// - the copy is older than STALE_MS (only back/forward restores those; links fetch anew).
// Changes other people make show within STALE_MS, as with a page left open.

/** A kept copy younger than this is shown as is (the same as staleTimes.dynamic). */
const STALE_MS = 30_000;

/** When each server render (by its id) was first shown in this tab. */
const firstShown = new Map<string, number>();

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
 * the server render. A new id is a fresh render: nothing to do. An id already shown is the router's
 * kept copy (a link back within 30 s, or back/forward): refreshed in the background only when it
 * may be out of date (see the top of this file).
 */
export function RefreshIfStale({ renderId }: { renderId: string }) {
  const router = useRouter();
  const handled = useRef<string | null>(null);
  useEffect(() => {
    if (handled.current === renderId) return;
    handled.current = renderId;
    const shownAt = firstShown.get(renderId);
    if (shownAt === undefined) {
      firstShown.set(renderId, Date.now());
      return;
    }
    if (lastChange() >= shownAt || Date.now() - shownAt > STALE_MS) startTransition(() => router.refresh());
  }, [renderId, router]);
  return null;
}
