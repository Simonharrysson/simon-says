// When a kept or prefetched copy of a page counts as out of date, and the tab's one background
// refresh at a time (components/views/Freshness.tsx). Browser state only, no imports.

/** A copy rendered longer ago than this is refreshed when it shows (the same as staleTimes.dynamic). */
export const STALE_MS = 30_000;

/** A render this young was just made for this tab (a navigation, a save's own render), not kept. */
export const JUST_MADE_MS = 2_000;

/** After a refresh, the age rule rests this long: a wrong clock can never start a refresh loop. */
export const MIN_GAP_MS = 10_000;

/** A refresh not landed after this long is given up (what shows stops being inert). */
const GIVE_UP_MS = 15_000;

/** Two refresh requests this close are one (the org tabs and the page asking at the same moment). */
const SAME_REFRESH_MS = 1_000;

interface State {
  /** This tab's clock minus the server's (ms), or null until the first render is seen. */
  offset: number | null;
  /** When this tab last started a background refresh (this tab's clock). */
  refreshedAt: number;
  /** A refresh is on its way: the next render answers it. */
  awaiting: boolean;
  /** A refresh started and has not landed yet (what's on screen may be old). */
  revalidating: boolean;
  /** How many times this tab has cleared the router's cache with a refresh. */
  clears: number;
}

const state: State = { offset: null, refreshedAt: 0, awaiting: false, revalidating: false, clears: 0 };
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export type Verdict = "fresh" | "refresh";

/**
 * A render made at `renderedAt` (server clock) shows now. Is it fresh, or should a background
 * refresh start?
 *
 * The clock offset is set from the page load's own render (`documentAt`: when the document's
 * response arrived, `performance.timeOrigin + responseStart`, so a slow hydration doesn't count as
 * age) and again from each render that answers this tab's refresh (so a jump of the computer's
 * clock heals at the next refresh instead of making every copy look old).
 *
 * - The render answers this tab's refresh: fresh.
 * - This tab wrote something (`lastChangeAt`) after its last refresh, and the copy was rendered
 *   before the write or is older than JUST_MADE_MS: refresh (one refresh answers every write
 *   before it).
 * - The copy is older than STALE_MS, and no refresh ran in the last MIN_GAP_MS: refresh.
 */
export function judge(renderedAt: number, now: number, lastChangeAt: number, documentAt?: number): Verdict {
  if (state.offset === null) state.offset = (documentAt ?? now) - renderedAt;
  if (state.awaiting && now - state.refreshedAt < MIN_GAP_MS) {
    state.awaiting = false;
    state.offset = now - renderedAt;
    return "fresh";
  }
  state.awaiting = false;
  // On this tab's clock. The offset holds the page load's own render and transfer time, so this
  // reads a little late: a render made for a request after a write never looks older than it.
  const renderedLocal = renderedAt + state.offset;
  const age = now - renderedLocal;
  if (lastChangeAt > state.refreshedAt && (age > JUST_MADE_MS || lastChangeAt > renderedLocal)) return "refresh";
  if (age > STALE_MS && now - state.refreshedAt > MIN_GAP_MS) return "refresh";
  return "fresh";
}

/**
 * Starts a background refresh (the caller then runs router.refresh()), unless one started within
 * SAME_REFRESH_MS: then false, and the caller does nothing.
 */
export function startRefresh(now: number): boolean {
  if (now - state.refreshedAt < SAME_REFRESH_MS) return false;
  state.refreshedAt = now;
  state.awaiting = true;
  state.revalidating = true;
  state.clears += 1;
  emit();
  // Never inert for good: a refresh that never lands is given up after a while.
  if (typeof setTimeout !== "undefined") setTimeout(() => now === state.refreshedAt && refreshLanded(), GIVE_UP_MS);
  return true;
}

/** The refresh landed (or was given up). */
export function refreshLanded(): void {
  if (!state.revalidating) return;
  state.revalidating = false;
  emit();
}

export function isRevalidating(): boolean {
  return state.revalidating;
}

/** How many refreshes have cleared the router's cache (prefetch bookkeeping resets on a change). */
export function cacheClears(): number {
  return state.clears;
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Test only. */
export function resetFreshness(): void {
  Object.assign(state, { offset: null, refreshedAt: 0, awaiting: false, revalidating: false, clears: 0 });
}
