"use client";

import { useEffect } from "react";

/**
 * On the sign-in page: if this document was loaded for another page and reached here by a client
 * navigation (Logga ut redirects here from a server action), load it again in full. The router's
 * memory (pages rendered ahead and kept, components/views/Freshness.tsx) then goes with the old
 * document, so nothing of the account that signed out stays in this tab.
 */
export function DropRouterMemory() {
  useEffect(() => {
    const loaded = (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.name;
    if (loaded && new URL(loaded).pathname !== window.location.pathname) window.location.replace(window.location.href);
  }, []);
  return null;
}
