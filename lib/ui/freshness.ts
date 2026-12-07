// When a kept or prefetched copy of a page counts as out of date (components/views/Freshness.tsx).
// Browser state only (the clock offset), no imports.

/** A copy rendered longer ago than this is refreshed when it shows (the same as staleTimes.dynamic). */
export const STALE_MS = 30_000;

/** A render this young (after the clock slack) was just made for this tab, not kept in memory. */
const JUST_MADE_MS = 2_000;

/** Clock slack: a change this close before a render's estimated time still counts as after it. */
const SLACK_MS = 1_000;

/**
 * This tab's clock minus the server's, plus the quickest render-to-screen seen: the smallest
 * (shown − rendered) of any render. Fresh renders keep it close to the true offset, so a render's
 * time can be read on this tab's clock without trusting either clock to agree.
 */
let offset = Number.POSITIVE_INFINITY;

/** When a server render, rendered at `renderedAt` (server clock), happened on this tab's clock. */
export function renderedLocally(renderedAt: number, now: number): number {
  offset = Math.min(offset, now - renderedAt);
  return renderedAt + offset - SLACK_MS;
}

/** When this tab last asked for a refresh (this tab's clock): a change before it is answered by it. */
let refreshedAt = 0;

/** A background refresh starts now. */
export function noteRefresh(now: number): void {
  refreshedAt = now;
}

/**
 * Should a copy rendered at `renderedLocal` (this tab's clock) be refreshed now? A change after
 * the render counts only if no refresh was asked for since it: the refresh's own render (or a
 * server action's), arriving within the clock slack of the change, never starts another one.
 */
export function isStale(renderedLocal: number, now: number, lastChangeAt: number): boolean {
  const age = now - renderedLocal;
  if (age > STALE_MS) return true;
  // A render that arrives within JUST_MADE_MS of being made answers a request made now (a
  // navigation, a refresh, a server action's own render, a component's router.refresh() after
  // its save): it already holds what this tab wrote. Only an older copy from memory can miss it.
  return age > JUST_MADE_MS && lastChangeAt >= renderedLocal && lastChangeAt > refreshedAt;
}

/** Test only: forget the clock offset. */
export function resetClock(): void {
  offset = Number.POSITIVE_INFINITY;
  refreshedAt = 0;
}
