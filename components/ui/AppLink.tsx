"use client";

import Link, { type LinkProps } from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useSyncExternalStore, type AnchorHTMLAttributes, type Ref } from "react";
import { cacheClears, isRevalidating, subscribe } from "@/lib/ui/freshness";
import { loadFreshOnNavigate, sessionMarks, willLoadFresh } from "@/lib/ui/deployment";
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
   *   (at most every 30 s, and as soon as those 30 s end), plus on intent (a prefetch next still
   *   holds costs nothing): the top rail's sections, few and nearly always used, so a click shows
   *   them from memory;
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
 * Renders `hrefs` ahead (with their data) in idle time when mounted, at most every `every` ms per
 * page (lib/ui/warm.ts). With `followClears` (default), again after a refresh cleared the router's
 * cache, once that refresh has landed (never alongside it); with `retry`, a page skipped because
 * its interval had not ended is rendered ahead as soon as it ends, so it is never left cold; with
 * `skipShown`, never the page on screen. A prefetch next still holds is not fetched again.
 * Nothing on a low-data connection.
 */
export function useWarmAhead(
  hrefs: string[],
  enabled: boolean,
  opts: { delay?: number; every?: number; followClears?: boolean; retry?: boolean; skipShown?: boolean } = {},
) {
  const router = useRouter();
  const { delay = 0, every = REWARM_MS, followClears = true, retry = false, skipShown = false } = opts;
  // Only a warming link follows the refreshes (any other link never re-renders for them).
  const clears = useSyncExternalStore(subscribe, enabled && followClears ? cacheClears : zero, zero);
  const revalidating = useSyncExternalStore(subscribe, enabled ? isRevalidating : no, no);
  const key = hrefs.join(" ");
  useEffect(() => {
    // A newer deployment serves the site: the next click is a full load (lib/ui/deployment.ts).
    if (!enabled || revalidating || !key || willLoadFresh(sessionMarks())) return;
    const prefetch = (href: string) => router.prefetch(href, { kind: "full" } as Parameters<typeof router.prefetch>[1]);
    // `skipShown`: the page on screen was just rendered (it is what a refresh renders).
    const skip = skipShown ? (href: string) => href === window.location.pathname + window.location.search : undefined;
    const run = () => warmInIdle(key.split(" "), prefetch, { delay, every, retry, skip });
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
  }, [key, enabled, revalidating, clears, delay, every, retry, skipShown, router]);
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
  // A "warm" link asks on intent too: next answers from memory while it still holds the page, and
  // fetches it after a refresh cleared it (so a hover never finds the rail cold).
  const warm = () => !willLoadFresh(sessionMarks()) && router.prefetch(href, full ? ({ kind: "full" } as Parameters<typeof router.prefetch>[1]) : undefined);
  const dwell = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(dwell.current), []);
  useWarmAhead([href], warmed, { retry: true });
  const types = viewTransition ? NAV : undefined;
  // A newer deployment serves the site: this navigation loads the page in full instead (lib/ui/deployment.ts).
  const navigate: LinkProps["onNavigate"] = (e) => {
    if (loadFreshOnNavigate(href, e)) return;
    if (!viewTransition) markPlainNav(href);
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
