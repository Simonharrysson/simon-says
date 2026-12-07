// When a kept or prefetched copy of a page counts as out of date, and the tab's one background
// refresh at a time (components/views/Freshness.tsx). Browser state only, no imports.

/** A copy rendered longer ago than this is refreshed when it shows (the same as staleTimes.dynamic). */
export const STALE_MS = 30_000;

/** A render this young was just made for this tab (a navigation, a save's own render), not kept. */
export const JUST_MADE_MS = 2_000;

/**
 * A copy made before this tab's own write is refreshed only once it has stayed on screen this long:
 * a page passed through while switching quickly after a save is never refreshed (a refresh clears
 * the router's cache). An old copy of a page with live meeting state (`"refresh-now"`, the org
 * page) never waits.
 */
export const SETTLE_MS = 600;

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
  /** A copy judged out of date is on screen, its refresh waiting for it to settle (SETTLE_MS). */
  scheduled: boolean;
  /** How many times the router's cache was (or may have been) cleared by a refresh. */
  clears: number;
  /** The refresh running now (0: none), so an older one landing can't end it. */
  token: number;
  /** The last render shown (its URL and id): a new render of the same URL is a refresh. */
  shownPath: string;
  shownId: string;
}

const state: State = { offset: null, refreshedAt: 0, awaiting: false, revalidating: false, scheduled: false, clears: 0, token: 0, shownPath: "", shownId: "" };
let tokens = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/** "refresh": after SETTLE_MS on screen (this tab wrote since); "refresh-now": old, at once where live state shows. */
export type Verdict = "fresh" | "refresh" | "refresh-now";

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
 * - The copy is older than STALE_MS, and no refresh ran in the last MIN_GAP_MS: refresh now (it
 *   may show a meeting that has ended; it is refreshed as it shows, never after a wait).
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
  // `lastChangeAt > renderedLocal`: a copy made before the write. TrackWrites notes a write again
  // when its answer lands, so a server action whose answer is slower than its own render can cost
  // one extra (background, harmless) refresh; never more, as that refresh answers it.
  const old = age > STALE_MS && now - state.refreshedAt > MIN_GAP_MS;
  if (old) return "refresh-now";
  if (lastChangeAt > state.refreshedAt && (age > JUST_MADE_MS || lastChangeAt > renderedLocal)) return "refresh";
  return "fresh";
}

/**
 * Starts a background refresh (the caller then runs router.refresh() and, when it settles, calls
 * `refreshLanded(token)`), unless one started within SAME_REFRESH_MS: then 0, and the caller does
 * nothing.
 */
export function startRefresh(now: number): number {
  if (now - state.refreshedAt < SAME_REFRESH_MS) return 0;
  const token = ++tokens;
  Object.assign(state, { refreshedAt: now, awaiting: true, revalidating: true, scheduled: false, token, clears: state.clears + 1 });
  emit();
  // Never inert for good: a refresh that never lands is given up after a while.
  if (typeof setTimeout !== "undefined") setTimeout(() => refreshLanded(token), GIVE_UP_MS);
  return token;
}

/** The refresh `token` landed (or was given up). An older refresh landing changes nothing. */
export function refreshLanded(token: number): void {
  if (!state.revalidating || token !== state.token) return;
  state.revalidating = false;
  state.token = 0;
  emit();
}

/**
 * A render shows at `path`. A new render of the URL already showing came from a refresh (ours or
 * any router.refresh() in the app): the router's cache was cleared, so prefetch bookkeeping resets.
 */
export function noteShown(path: string, renderId: string): void {
  // Our own refresh (still awaited) already counted its clear in startRefresh.
  const refreshed = path === state.shownPath && renderId !== state.shownId && !state.awaiting;
  state.shownPath = path;
  state.shownId = renderId;
  if (refreshed) {
    state.clears += 1;
    emit();
  }
}

/** A copy judged out of date shows and its refresh waits to start (on: scheduled; off: left or dropped). */
export function noteScheduled(on: boolean): void {
  if (state.scheduled === on) return;
  state.scheduled = on;
  emit();
}

/** What shows may be old: its refresh is waiting to start or running. */
export function isRevalidating(): boolean {
  return state.revalidating || state.scheduled;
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
  Object.assign(state, { offset: null, refreshedAt: 0, awaiting: false, revalidating: false, scheduled: false, clears: 0, token: 0, shownPath: "", shownId: "" });
  tokens = 0;
}
