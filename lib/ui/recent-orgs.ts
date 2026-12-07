// Which organisations this browser opened last, newest first: the top rail renders only those
// ahead (components/views/AppNav.tsx), not every org the user is in. Ids only, in localStorage;
// only ids that are in the signed-in user's own switcher list are ever used (`recentFirst`), so
// another account on the same browser never prefetches an org it isn't in. Browser only.

const KEY = "simon-says:recent-orgs";
const KEEP = 20;

function read(): string[] {
  try {
    const v = JSON.parse(window.localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** The org `id` was opened now. */
export function noteOrgVisit(id: string): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify([id, ...read().filter((x) => x !== id)].slice(0, KEEP)));
  } catch {
    // Storage off or full: the switcher's order is used instead.
  }
}

/**
 * The first `n` of `ids` (the user's orgs, in the switcher's order), the most recently opened
 * first; orgs never opened here follow in the switcher's order.
 */
export function recentFirst(ids: string[], n: number, recent: string[] = typeof window === "undefined" ? [] : read()): string[] {
  const mine = new Set(ids);
  const opened = recent.filter((id) => mine.has(id));
  return [...opened, ...ids.filter((id) => !opened.includes(id))].slice(0, n);
}
