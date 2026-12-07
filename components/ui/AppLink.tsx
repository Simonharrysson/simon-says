"use client";

import Link, { type LinkProps } from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, type AnchorHTMLAttributes, type Ref } from "react";
import { useCacheClears } from "@/components/views/Freshness";
import { loadFreshOnNavigate, sessionMarks, willLoadFresh } from "@/lib/ui/deployment";
import { isClientRoute, mayPrefetchData } from "@/lib/ui/links";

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
};

/** When each href was last rendered ahead by a "warm" link (this tab's clock). */
const warmedAt = new Map<string, number>();
/** A "warm" link renders its page ahead at most this often (a refresh clears the cache each time). */
const REWARM_MS = 30_000;

/**
 * "warm": render the page ahead (with its data) when the link mounts, and again after a refresh
 * cleared the router's cache, at most every REWARM_MS per page, so refreshes never multiply into
 * server renders. A prefetch next still holds is not fetched again.
 */
function useWarmAhead(href: string, enabled: boolean, router: ReturnType<typeof useRouter>) {
  const clears = useCacheClears();
  useEffect(() => {
    // A newer deployment serves the site: the next click is a full load (lib/ui/deployment.ts).
    if (!enabled || willLoadFresh(sessionMarks())) return;
    const now = Date.now();
    if (now - (warmedAt.get(href) ?? 0) < REWARM_MS) return;
    warmedAt.set(href, now);
    router.prefetch(href, { kind: "full" } as Parameters<typeof router.prefetch>[1]);
  }, [href, enabled, router, clears]);
}

/**
 * An in-app link. App routes navigate client-side with next/link (no blank page: the header
 * stays and the route's skeleton shows at once); everything else (lib/ui/links.ts: the live
 * page, route handlers, other sites, new tabs, downloads) is a plain <a>.
 */
export function AppLink({ href, prefetch = "intent", data, onMouseEnter, onFocus, onTouchStart, onNavigate, ...rest }: AppLinkProps) {
  const router = useRouter();
  const client = isClientRoute(href) && !rest.target && rest.download === undefined;
  const full = client && (data ?? mayPrefetchData(href));
  // `kind` "full" is next's PrefetchKind.FULL (the data too); the public type does not list it.
  const warm = () => !willLoadFresh(sessionMarks()) && router.prefetch(href, full ? ({ kind: "full" } as Parameters<typeof router.prefetch>[1]) : undefined);
  useWarmAhead(href, client && prefetch === "warm" && full, router);
  // A newer deployment serves the site: this navigation loads the page in full instead (lib/ui/deployment.ts).
  const navigate: LinkProps["onNavigate"] = (e) => {
    if (loadFreshOnNavigate(href, e)) return;
    onNavigate?.(e);
  };
  if (!client) {
    return <a href={href} onMouseEnter={onMouseEnter} onFocus={onFocus} onTouchStart={onTouchStart} {...rest} />;
  }
  if (prefetch === "viewport") {
    // next's default as the link shows: the loading state only.
    return <Link href={href} prefetch={null} transitionTypes={NAV} onNavigate={navigate} onMouseEnter={onMouseEnter} onFocus={onFocus} onTouchStart={onTouchStart} {...rest} />;
  }
  return (
    <Link
      href={href}
      prefetch={false}
      transitionTypes={NAV}
      onNavigate={navigate}
      onMouseEnter={(e) => {
        warm();
        onMouseEnter?.(e);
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
