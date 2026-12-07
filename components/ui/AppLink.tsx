"use client";

import Link, { type LinkProps } from "next/link";
import { useRouter } from "next/navigation";
import type { AnchorHTMLAttributes, Ref } from "react";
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
   * - "warm": as soon as the link shows, and again whenever the router's cache is cleared (a
   *   refresh): the top rail's sections, few and nearly always used, so a click shows them from
   *   memory;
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

/**
 * An in-app link. App routes navigate client-side with next/link (no blank page: the header
 * stays and the route's skeleton shows at once); everything else (lib/ui/links.ts: the live
 * page, route handlers, other sites, new tabs, downloads) is a plain <a>.
 */
export function AppLink({ href, prefetch = "intent", data, onMouseEnter, onFocus, onTouchStart, onNavigate, ...rest }: AppLinkProps) {
  const router = useRouter();
  if (!isClientRoute(href) || rest.target || rest.download !== undefined) {
    return <a href={href} onMouseEnter={onMouseEnter} onFocus={onFocus} onTouchStart={onTouchStart} {...rest} />;
  }
  const full = data ?? mayPrefetchData(href);
  if (prefetch === "viewport" || prefetch === "warm") {
    // prefetch={true}: next's full prefetch (the page's data, kept for staleTimes.static); `null`:
    // its default (the loading state). A kept copy is revalidated when it shows (Freshness.tsx).
    return <Link href={href} prefetch={prefetch === "warm" && full ? true : null} transitionTypes={NAV} onNavigate={onNavigate} onMouseEnter={onMouseEnter} onFocus={onFocus} onTouchStart={onTouchStart} {...rest} />;
  }
  // `kind` "full" is next's PrefetchKind.FULL (the data too); the public type does not list it.
  const warm = () => router.prefetch(href, full ? ({ kind: "full" } as Parameters<typeof router.prefetch>[1]) : undefined);
  return (
    <Link
      href={href}
      prefetch={false}
      transitionTypes={NAV}
      onNavigate={onNavigate}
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
