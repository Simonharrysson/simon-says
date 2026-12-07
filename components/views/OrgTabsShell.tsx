"use client";

import Link from "next/link";
import { loadFreshOnNavigate } from "@/lib/ui/deployment";
import { useRouter } from "next/navigation";
import { Activity, createContext, startTransition, useContext, useEffect, useOptimistic, useRef, useState, type ReactNode } from "react";
import { useEntrance } from "@/components/motion/Enter";
import { useSlider } from "@/components/motion/Slider";
import { Skeleton } from "@/components/ui/skeleton";
import { MeetingCardsSkeleton } from "./MeetingCardsSkeleton";
import { useBackgroundRefresh, useCacheClears, useRevalidating } from "./Freshness";

/** moten | installningar, and personer with the tree (0050, 0072). */
export type OrgTabId = "moten" | "installningar" | "personer";

/** How long next keeps a full prefetch (staleTimes.static, 5 min): only then is it fetched again. */
const KEPT_MS = 5 * 60_000;

/**
 * The förening page's tab bar and panels. The tabs stay real links (`?flik=`, shareable and
 * reloadable; the server still decides which tab a URL shows, see lib/orgs/tabs.ts), but a click
 * no longer waits for the server:
 *
 * - the tab is marked at once (optimistic `aria-current`) and its panel shows: the last visited
 *   content, kept mounted but hidden in <Activity> (state, open folds and drafts survive), or a
 *   panel-shaped skeleton on a first visit;
 * - kept or prefetched content may be old (a meeting ended meanwhile), so until the server's
 *   fresh render has replaced it, the controls that act on live meeting state (Starta, Fortsätt,
 *   Avsluta: `LiveGate`) are held, and dim only if that takes over 600 ms (a usual refresh lands
 *   first, so nothing flashes); the rest of the panel, its links included, works at once. Content
 *   from a prefetch is refreshed as soon as it shows;
 * - hovering, focusing or touching a tab prefetches it in full, so a first visit is usually
 *   instant too. The tab bar prefetches nothing without intent (the top rail renders the user's
 *   most recent orgs' Möten ahead: components/views/AppNav.tsx).
 *
 * Motion: the underline slides to the tab on the app's spring (components/motion/Slider.tsx); hover
 * is a plain CSS background. The panel's cards rise in with a short stagger
 * (components/motion/Enter.tsx): the optimistic swap is a sync render, which React never runs as a
 * view transition, so the entrance lives on the panel itself. It replays whenever <Activity> shows
 * a panel again, and a page load (hydration) never runs it.
 */
export function OrgTabsShell({
  active,
  tabs,
  label,
  loadingLabel,
  between,
  settingsNav = false,
  children,
}: {
  /** The tab the server rendered (the source of truth; the optimistic tab falls back to it). */
  active: OrgTabId;
  tabs: { id: OrgTabId; label: string; href: string }[];
  label: string;
  loadingLabel: string;
  /** Between the tab bar and the panel: the page notice and the Kom igång card. */
  between?: ReactNode;
  /** Inställningar has the förening's section sub-nav (its skeleton shows it). Företag: no. */
  settingsNav?: boolean;
  /** The active tab's panel, rendered by the server. */
  children: ReactNode;
}) {
  const router = useRouter();
  const [shown, setShown] = useOptimistic(active);
  const [switched, setSwitched] = useState(false);
  // Each visited tab's last server render. Updated during render when the server sends a new one.
  const [panels, setPanels] = useState<Partial<Record<OrgTabId, ReactNode>>>(() => ({ [active]: children }));
  if (panels[active] !== children) setPanels((p) => ({ ...p, [active]: children }));

  const prefetchedAt = useRef<Partial<Record<OrgTabId, number>>>({});
  // A refresh cleared the router's cache: no prefetch is kept any more.
  const clears = useCacheClears();
  useEffect(() => {
    prefetchedAt.current = {};
  }, [clears]);
  // The page's own background refresh (Freshness.tsx): what shows may be old until it lands.
  const revalidating = useRevalidating();
  const refreshFor = useRef<OrgTabId | null>(null);
  const warm = (tab: { id: OrgTabId; href: string }) => {
    if (tab.id === active) return;
    // Another hover while next still holds the prefetch is a cache hit, not new data: keep the
    // first prefetch's time, so a later click knows how old what it shows is.
    const at = prefetchedAt.current[tab.id];
    if (at && Date.now() - at < KEPT_MS) return;
    prefetchedAt.current[tab.id] = Date.now();
    // A full prefetch (the page's data, not only its loading state). `kind` is next's
    // PrefetchKind.FULL; the public type does not list it yet.
    router.prefetch(tab.href, { kind: "full" } as Parameters<typeof router.prefetch>[1]);
  };
  // A tab served from a prefetch (as old as the prefetch) is refreshed once it shows; the
  // refresh also drops that cache entry, so the next hover prefetches anew.
  // One refresh with the page's own (Freshness.tsx): whichever asks first runs it, and the panel
  // stays inert until it lands (`revalidating`).
  const refresh = useBackgroundRefresh();
  useEffect(() => {
    if (refreshFor.current === active) {
      refreshFor.current = null;
      delete prefetchedAt.current[active];
      refresh();
    }
  }, [active, refresh]);

  const slider = useSlider<HTMLElement>(shown);

  return (
    <>
      {/* One tab (a member without the tree: Möten only) is no choice: no bar. */}
      {tabs.length > 1 && (
      <nav ref={slider.ref} aria-label={label} className="relative -mt-2 flex gap-1 border-b border-line" data-slider={slider.ready || undefined}>
        <span aria-hidden="true" data-slider-mark="active" className="pointer-events-none absolute top-0 left-0" style={slider.activeStyle}>
          <span className="absolute inset-x-0 -bottom-px h-0.5 rounded-full bg-ink" />
        </span>
        {tabs.map((tab) => (
          <Link
            key={tab.id}
            href={tab.href}
            prefetch={false}
            scroll={false}
            transitionTypes={["tab"]}
            aria-current={tab.id === shown ? "page" : undefined}
            data-slider-key={tab.id}
            onMouseEnter={() => warm(tab)}
            onFocus={() => warm(tab)}
            onTouchStart={() => warm(tab)}
            onNavigate={(e) => {
              // A newer deployment serves the site: this tab loads in full (lib/ui/deployment.ts).
              if (loadFreshOnNavigate(tab.href, e)) return;
              refreshFor.current = prefetchedAt.current[tab.id] ? tab.id : null;
              // Urgent, so it lands in the same sync render as the optimistic tab.
              setSwitched(true);
              startTransition(() => setShown(tab.id));
            }}
            className="press relative -mb-px inline-flex min-h-10 flex-none items-center rounded-t-md px-3 text-sm font-medium text-ink-3 no-underline hover:bg-sunk after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:origin-center after:scale-x-0 after:rounded-full after:bg-ink after:transition-transform after:duration-200 after:ease-out hover:text-ink hover:no-underline focus-visible:outline-offset-[-2px] aria-[current=page]:text-ink aria-[current=page]:after:scale-x-100 max-md:min-h-11"
          >
            {tab.label}
          </Link>
        ))}
      </nav>
      )}
      {between}
      {tabs.map((tab) => {
        const panel = panels[tab.id];
        if (panel === undefined && tab.id !== shown) return null;
        // Not yet confirmed by the server: the navigation is pending, or the prefetched copy is
        // being refreshed.
        const stale = panel !== undefined && tab.id === shown && (shown !== active || revalidating || refreshFor.current === tab.id);
        return (
          <Activity key={tab.id} mode={tab.id === shown ? "visible" : "hidden"}>
            {panel === undefined ? (
              <TabSkeleton tab={tab.id} label={loadingLabel} settingsNav={settingsNav} />
            ) : (
              <TabPanel stale={stale} replay={switched}>
                {panel}
              </TabPanel>
            )}
          </Activity>
        );
      })}
    </>
  );
}

/** Is what this panel shows possibly old (its fresh render not landed yet)? */
const StaleCopy = createContext(false);

/** A tab's content. Its cards rise in when it arrives after a click, and each time it is shown again. */
function TabPanel({ stale, replay, children }: { stale: boolean; replay: boolean; children: ReactNode }) {
  const ref = useEntrance<HTMLDivElement>(replay);
  return (
    <div ref={ref} data-panel data-tab-in="" className="contents">
      <StaleCopy.Provider value={stale}>{children}</StaleCopy.Provider>
    </div>
  );
}

/**
 * Controls that act on a meeting's live state (Starta, Fortsätt, Avsluta): held (inert) while the
 * panel may be old, until the server's fresh render lands, so a meeting that ended meanwhile is
 * never continued or ended from an old copy. Dims only if that takes over 600 ms. Outside an org
 * tab panel: never held.
 */
export function LiveGate({ children }: { children: ReactNode }) {
  const stale = useContext(StaleCopy);
  return (
    <div
      data-live-gate=""
      className="contents [&>*]:transition-opacity [&>*]:duration-200 [&[data-stale]>*]:opacity-60 [&[data-stale]>*]:delay-[600ms]"
      data-stale={stale || undefined}
      inert={stale}
      aria-busy={stale || undefined}
    >
      {children}
    </div>
  );
}

/** A first visit's placeholder, shaped like the tab's panels so nothing jumps when it arrives. */
function TabSkeleton({ tab, label, settingsNav }: { tab: OrgTabId; label: string; settingsNav: boolean }) {
  return (
    <div className="flex flex-col gap-6" aria-busy="true">
      <span className="sr-only" role="status">
        {label}
      </span>
      {tab === "installningar" && !settingsNav ? (
        <>
          <Skeleton className="h-72 rounded-lg" />
          <Skeleton className="h-48 rounded-lg" />
          <Skeleton className="h-40 rounded-lg" />
        </>
      ) : tab === "installningar" ? (
        // The sub-nav (chips, a sidebar from 1024 px) beside the first section's panels.
        <div className="grid items-start gap-6 lg:grid-cols-[13rem_minmax(0,1fr)] lg:gap-8">
          <div className="flex flex-wrap gap-2 lg:flex-col lg:gap-1">
            {[0, 1, 2, 3, 4].map((i) => (
              <Skeleton key={i} className="h-10 w-24 rounded-full max-md:h-11 lg:h-9 lg:w-full lg:rounded-md" />
            ))}
          </div>
          <div className="flex flex-col gap-6">
            <Skeleton className="h-96 rounded-lg" />
            <Skeleton className="h-32 rounded-lg" />
          </div>
        </div>
      ) : tab === "moten" ? (
        // The Nästa möte card, then the meeting cards.
        <>
          <Skeleton className="h-44 rounded-lg" />
          <MeetingCardsSkeleton />
        </>
      ) : (
        <>
          <Skeleton className="h-44 rounded-lg" />
          <Skeleton className="h-80 rounded-lg" />
        </>
      )}
    </div>
  );
}
