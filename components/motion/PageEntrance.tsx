"use client";

import { usePathname } from "next/navigation";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { reducedMotion } from "@/lib/motion";
import { takePlainNav } from "@/lib/ui/plain-nav";
import { enter, enterItems } from "./Enter";

/** Regions with an entrance of their own. */
const OWN = "[data-enter], [data-tab-in]";
/** How long a page's content may take to arrive after its skeleton and still rise in. */
const WAIT_MS = 5_000;

/**
 * The page's entrance after a navigation that runs no view transition (the top rail and the
 * organisation switcher: they are switched between quickly, and a running view transition would
 * hold the next click; components/ui/AppLink.tsx `viewTransition`). The new page's cards rise in
 * (components/motion/Enter.tsx), except where a region has its own entrance. Never on a page load,
 * never under reduced motion, and never in the way: the animation is WAAPI on transform and
 * opacity, input works throughout and a next navigation simply starts its own.
 */
export function PageEntrance({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const path = usePathname();
  useLayoutEffect(() => {
    const root = ref.current;
    if (!takePlainNav() || !root || reducedMotion()) return;
    // The page's own content is in (not only the route's skeleton, which is aria-busy).
    const ready = () => enterItems(root, OWN).some((el) => !el.closest('[aria-busy="true"]'));
    if (ready()) return enter(root, OWN);
    // Not shown from memory: the route's skeleton came first. The content rises in when it
    // arrives (a mutation observer runs before that frame paints), once.
    let cancel: () => void = () => {};
    const obs = new MutationObserver(() => {
      if (!ready()) return;
      obs.disconnect();
      cancel = enter(root, OWN);
    });
    obs.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["aria-busy"] });
    const timer = setTimeout(() => obs.disconnect(), WAIT_MS);
    return () => {
      clearTimeout(timer);
      obs.disconnect();
      cancel();
    };
  }, [path]);
  return (
    <div ref={ref} className="contents">
      {children}
    </div>
  );
}
