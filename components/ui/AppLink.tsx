"use client";

import Link, { type LinkProps } from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useSyncExternalStore, type AnchorHTMLAttributes, type Ref } from "react";
import { cacheClears, isRevalidating, subscribe } from "@/lib/ui/freshness";
import { isClientRoute, mayPrefetchData } from "@/lib/ui/links";
import { REWARM_MS, warmInIdle } from "@/lib/ui/warm";
import { markPlainNav } from "@/lib/ui/plain-nav";

/** The view-transition type of a link navigation (app/(app)/layout.tsx). */
const NAV = ["nav"];

export type AppLinkProps = AnchorHTMLAttributes<HTMLAnchorElement> & {
  href: string;
  ref?: Ref<HTMLAnchorElement>;
  /**
   * When to warm the route, with its data where that is allowed (lib/ui/links.ts `mayPrefetchData`;
   * other routes warm their loading state only):
   * - "intent" (default): on hover, focus or touch, so a long list never floods the server;
   * - "warm": as soon as the link mounts, and again after a refresh cleared the router's cache
   *   (at most every 30 s), plus on intent: the top rail's sections, few and nearly always used,
   *   so a click shows them from memory;
   * - "viewport": the loading state only, as the link shows.
   */
  prefetch?: "viewport" | "intent" | "warm";
  /**
   * Override `mayPrefetchData` for this link: true when the caller knows the page only reads now
   * (Privat once its space exists), false to never prefetch its data.
   */
  data?: boolean;
  /** A client navigation is starting (next/link's; never called for a plain <a>). */
  onNavigate?: LinkProps["onNavigate"];
  /**
   * Animate the page swap (the layout's "nav" view transition). Off for links that are switched
   * between quickly (the top rail, the organisation switcher): a running view transition holds
   * the next navigation until it ends, so fast clicks would wait on the animation; those pages rise
   * in with their own entrance instead (components/motion/Enter.tsx).
   */
  viewTransition?: boolean;
};

const zero = () => 0;
const no = () => false;

/** A hovered link renders its page ahead after this long (a pointer sweeping over a list doesn't). */
const HOVER_DWELL_MS = 60;

/**
 * Renders `hrefs` ahead (with their data) in idle time when mounted, and again after a refresh
 * cleared the router's cache, once that refresh has landed (never alongside it), at most every
 * `every` ms per page, so refreshes never multiply into server renders (lib/ui/warm.ts). A
 * prefetch next still holds is not fetched again.
 */
export function useWarmAhead(hrefs: string[], enabled: boolean, opts: { delay?: number; every?: number } = {}) {
  const router = useRouter();
  // Only a warming link follows the refreshes (any other link never re-renders for them).
  const clears = useSyncExternalStore(subscribe, enabled ? cacheClears : zero, zero);
  const revalidating = useSyncExternalStore(subscribe, enabled ? isRevalidating : no, no);
  const key = hrefs.join(" ");
  const { delay = 0, every = REWARM_MS } = opts;
  useEffect(() => {
    if (!enabled || revalidating || !key) return;
    const run = () => warmInIdle(key.split(" "), (href) => router.prefetch(href, { kind: "full" } as Parameters<typeof router.prefetch>[1]), { delay, every });
    let cancel = run();
    // Back in a tab that was hidden: render ahead what waited (and what went old meanwhile).
    const onShow = () => {
      if (document.visibilityState !== "visible") return;
      cancel();
      cancel = run();
    };
    document.addEventListener("visibilitychange", onShow);
    return () => {
      cancel();
      document.removeEventListener("visibilitychange", onShow);
    };
  }, [key, enabled, revalidating, clears, delay, every, router]);
}

/**
 * An in-app link. App routes navigate client-side with next/link (no blank page: the header
 * stays and the route's skeleton shows at once); everything else (lib/ui/links.ts: the live
 * page, route handlers, other sites, new tabs, downloads) is a plain <a>.
 */
export function AppLink({ href, prefetch = "intent", data, viewTransition = true, onMouseEnter, onMouseLeave, onFocus, onTouchStart, onNavigate, ...rest }: AppLinkProps) {
  const router = useRouter();
  const client = isClientRoute(href) && !rest.target && rest.download === undefined;
  const full = client && (data ?? mayPrefetchData(href));
  const warmed = client && prefetch === "warm" && full;
  // `kind` "full" is next's PrefetchKind.FULL (the data too); the public type does not list it.
  // A "warm" link's page is already rendered ahead (and kept fresh by useWarmAhead): intent adds nothing.
  const warm = () => {
    if (!warmed) router.prefetch(href, full ? ({ kind: "full" } as Parameters<typeof router.prefetch>[1]) : undefined);
  };
  const dwell = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(dwell.current), []);
  useWarmAhead([href], warmed);
  const types = viewTransition ? NAV : undefined;
  const navigate: LinkProps["onNavigate"] = viewTransition
    ? onNavigate
    : (e) => {
        markPlainNav();
        onNavigate?.(e);
      };
  if (!client) {
    return <a href={href} onMouseEnter={onMouseEnter} onMouseLeave={onMouseLeave} onFocus={onFocus} onTouchStart={onTouchStart} {...rest} />;
  }
  if (prefetch === "viewport") {
    // next's default as the link shows: the loading state only.
    return <Link href={href} prefetch={null} transitionTypes={types} onNavigate={navigate} onMouseEnter={onMouseEnter} onMouseLeave={onMouseLeave} onFocus={onFocus} onTouchStart={onTouchStart} {...rest} />;
  }
  return (
    <Link
      href={href}
      prefetch={false}
      transitionTypes={types}
      onNavigate={navigate}
      onMouseEnter={(e) => {
        // After a short dwell, outside the event: the hover itself never waits on the prefetch.
        clearTimeout(dwell.current);
        dwell.current = setTimeout(warm, HOVER_DWELL_MS);
        onMouseEnter?.(e);
      }}
      onMouseLeave={(e) => {
        clearTimeout(dwell.current);
        onMouseLeave?.(e);
      }}
      onFocus={(e) => {
        warm();
        onFocus?.(e);
      }}
      onTouchStart={(e) => {
        warm();
        onTouchStart?.(e);
      }}
      {...rest}
    />
  );
}
