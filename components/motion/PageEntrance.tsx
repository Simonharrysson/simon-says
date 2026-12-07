"use client";

import { usePathname } from "next/navigation";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { reducedMotion } from "@/lib/motion";
import { takePlainNav } from "@/lib/ui/plain-nav";
import { enter } from "./Enter";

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
    if (!takePlainNav() || !ref.current || reducedMotion()) return;
    return enter(ref.current, "[data-enter], [data-tab-in]");
  }, [path]);
  return (
    <div ref={ref} className="contents">
      {children}
    </div>
  );
}
