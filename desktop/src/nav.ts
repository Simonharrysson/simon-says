// Pure navigation rules for the app's windows (unit-tested in test/nav.test.ts).

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parse(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

/** May the window show this URL? Only our own origin. */
export function isOurs(url: string, origin: string): boolean {
  return parse(url)?.origin === origin;
}

/** May this URL go to the default browser? Only http and https (never file:, javascript:, custom schemes). */
export function isExternalSafe(url: string): boolean {
  const u = parse(url);
  return u !== null && (u.protocol === "https:" || u.protocol === "http:");
}

/**
 * The start of a Google sign-in (the /login button sends the page to Supabase's authorize endpoint,
 * then Google). Google refuses embedded web views, so the app starts its browser sign-in instead.
 */
export function isGoogleSignInStart(url: string): boolean {
  const u = parse(url);
  if (!u || u.protocol !== "https:") return false;
  // A signed-in person's extra Google access (Drive, calendar: /auth/callback?…&atkomst=…) is no sign-in.
  if ((u.searchParams.get("redirect_to") ?? u.searchParams.get("redirect_uri") ?? "").includes("atkomst=")) return false;
  if (u.hostname === "accounts.google.com") return true;
  return u.hostname.endsWith(".supabase.co") && u.pathname.startsWith("/auth/v1/authorize");
}

/** ⌘N: a new meeting in the förening on screen, else in Privat (/meetings/ny picks it). */
export function newMeetingPath(currentUrl: string | null, origin: string): string {
  const u = currentUrl ? parse(currentUrl) : null;
  if (u && u.origin === origin) {
    const org = /^\/(?:orgs|meetings\/ny)\/([^/?#]+)/.exec(u.pathname)?.[1];
    if (org && UUID.test(org)) return `/meetings/ny/${org}`;
  }
  return "/meetings/ny";
}

/** Is this page Hem (where the search lives)? */
export function isHome(currentUrl: string | null, origin: string): boolean {
  const u = currentUrl ? parse(currentUrl) : null;
  return u !== null && u.origin === origin && (u.pathname === "/hem" || u.pathname === "/hem/");
}

/** The JS that focuses Hem's search field (components/home/MeetingSearch.tsx). */
export const FOCUS_SEARCH_JS = `(() => { const el = document.querySelector('input[type="search"][name="q"]'); if (el) { el.focus(); el.select(); return true; } return false; })()`;
