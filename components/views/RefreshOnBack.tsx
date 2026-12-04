"use client";

import { usePathname, useRouter } from "next/navigation";
import { startTransition, useEffect, useRef } from "react";

/** When the last back/forward happened (RefreshOnBack refreshes those itself). */
let lastPopAt = 0;

/**
 * Back/forward between signed-in pages shows the router's cached page at once (instant, with
 * its scroll position), then refreshes it in the background: something done on another page
 * (a task ticked, a meeting ended) is never shown stale for long. Before client navigation,
 * back was a full reload and always fresh; this keeps that promise.
 *
 * Only for a real change of page: history within a page (a förening tab's `?flik=`, an anchor)
 * keeps what it shows (the tab shell refreshes its own way), so it costs no server render and
 * no calendar call.
 */
export function RefreshOnBack() {
  const router = useRouter();
  const pathname = usePathname();
  const shownPath = useRef(pathname);
  useEffect(() => {
    shownPath.current = pathname;
  }, [pathname]);
  useEffect(() => {
    const onPop = () => {
      lastPopAt = Date.now();
      // The router has not re-rendered yet: shownPath is still the page being left.
      if (window.location.pathname === shownPath.current) return;
      // After the router has restored the page.
      setTimeout(() => startTransition(() => router.refresh()), 0);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [router]);
  return null;
}

/** Every server render this tab has already shown (by its render id). */
const shownRenders = new Set<string>();

/**
 * A link back to a page seen in the last 30 s is served from the router's cache at once
 * (next.config.ts `staleTimes.dynamic`), so Organisationer ↔ a förening ↔ Hem feels instant. That
 * copy may be old (a task ticked, a meeting ended, a change made by a client-side save), so this
 * refreshes it in the background as soon as it shows: stale-while-revalidate, one server render
 * per visit as before. A fresh render (a new id) is left alone; back/forward is RefreshOnBack's.
 * Rendered by `Fresh` (components/views/Fresh.tsx) on every signed-in page.
 */
export function RefreshIfCached({ renderId }: { renderId: string }) {
  const router = useRouter();
  const handled = useRef<string | null>(null);
  useEffect(() => {
    if (handled.current === renderId) return;
    handled.current = renderId;
    if (!shownRenders.has(renderId)) {
      shownRenders.add(renderId);
      return;
    }
    if (Date.now() - lastPopAt < 1000) return;
    startTransition(() => router.refresh());
  }, [renderId, router]);
  return null;
}
