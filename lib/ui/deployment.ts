// A tab running an older deployment's code (components/views/StaleClient.tsx). Browser state only.
//
// Long-lived tabs, and the Mac app above all, keep the JavaScript they loaded. Vercel's Skew
// Protection (on for this project, 12 h) keeps such a tab working: Next's own requests (page data,
// server actions, assets) carry the tab's deployment id and are served by the deployment it came
// from. Our own fetch("/api/…") calls carry nothing and reach the newest one, which is where an
// old page meets new rules (2026-12-07: the voice consent version). And after the 12 h even Next's
// requests go to the new deployment.
//
// So the tab asks now and then which deployment serves the site (/api/version, never pinned), and
// once it differs from the one this code was built for, the next client navigation (an in-app
// link, back/forward to another page) is a full page load instead: the new code arrives at a
// moment the person chose to leave the page anyway, so the switch can't be seen. Never on a timer,
// never while something holds the page (a recording), and never twice for the same deployment: a
// full load that still finds a mismatch (a cache, a wrong id) leaves the tab as it is, rather than
// making every click a full load.

/** The deployment this code was built for (next.config.ts `env`); empty in dev and tests: inert. */
export const BUILD_DEPLOYMENT: string = process.env.SS_DEPLOYMENT_ID ?? "";

/** Asked at most this often on focus or show. */
export const MIN_CHECK_GAP_MS = 60_000;
/** And this often while the tab stays visible. */
export const CHECK_EVERY_MS = 10 * 60_000;

/** The session-storage mark: this tab already made a full load to reach this deployment. */
export const RELOADED_FOR = "simon-says-deployment-reloaded";

/** Session storage, or whatever stands in for it in a test. */
export interface Marks {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

interface State {
  /** The deployment the server answered with last ("" until asked). */
  server: string;
  /** When it was last asked (this tab's clock). */
  checkedAt: number;
  /** Things that must not be cut by a full load (a recording): how many hold the page now. */
  holds: number;
}

const state: State = { server: "", checkedAt: 0, holds: 0 };

/** Is it time to ask again? On focus or show: not within MIN_CHECK_GAP_MS of the last time. */
export function shouldCheck(now: number, mine = BUILD_DEPLOYMENT): boolean {
  return mine !== "" && now - state.checkedAt >= MIN_CHECK_GAP_MS;
}

export function noteChecking(now: number): void {
  state.checkedAt = now;
}

/** The server answered with `server` (a non-string or empty answer counts as no answer). */
export function noteServer(server: unknown): void {
  if (typeof server === "string" && server) state.server = server;
}

/** This tab runs another deployment's code than the one serving the site now. */
export function isStale(mine = BUILD_DEPLOYMENT): boolean {
  return mine !== "" && state.server !== "" && state.server !== mine;
}

/**
 * Stale, and the loop guard not spent for this deployment: the next navigation becomes a full
 * load (unless something holds the page), so warming pages ahead is wasted. Once the guard is
 * spent, the tab works as before, prefetching included.
 */
export function willLoadFresh(marks: Marks | null, mine = BUILD_DEPLOYMENT): boolean {
  if (!isStale(mine)) return false;
  try {
    return marks?.getItem(RELOADED_FOR) !== state.server;
  } catch {
    return true;
  }
}

/**
 * May the next navigation be a full page load? Stale, nothing holds the page, and this tab has
 * not already made a full load to reach this very deployment (the loop guard).
 */
export function mayLoadFresh(marks: Marks | null, mine = BUILD_DEPLOYMENT): boolean {
  return state.holds === 0 && willLoadFresh(marks, mine);
}

/** About to make the full load: mark it, so a load that lands on the same mismatch stops here. */
export function markLoadingFresh(marks: Marks | null): void {
  try {
    marks?.setItem(RELOADED_FOR, state.server);
  } catch {
    // No session storage: the guard is gone, but each load still needs a click.
  }
}

/** Something that must not be cut (the voice recording) holds the page; call the result to let go. */
export function holdPageLoad(): () => void {
  state.holds += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    state.holds -= 1;
  };
}

/** This tab's session storage, or null where it can't be used. */
export function sessionMarks(): Marks | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/**
 * next/link's `onNavigate` (AppLink, the org tabs): stale and nothing holding the page, the client
 * navigation becomes a full load of the same URL. Called only for a navigation next/link was about
 * to make itself, so a link whose own click handler keeps the page (an in-place section switch)
 * is never touched. True when it took over.
 */
export function loadFreshOnNavigate(href: string, e: { preventDefault(): void }): boolean {
  if (typeof window === "undefined") return false;
  const marks = sessionMarks();
  if (!mayLoadFresh(marks)) return false;
  e.preventDefault();
  markLoadingFresh(marks);
  window.location.assign(href);
  return true;
}

/**
 * Back/forward from `from` to `to` (path + search each): another page, so loading it in full is
 * loading what was asked for. A hash-only step stays in place.
 */
export function popLeavesPage(from: string, to: string): boolean {
  return from !== to;
}

/** Test only. */
export function resetDeployment(): void {
  Object.assign(state, { server: "", checkedAt: 0, holds: 0 });
}
