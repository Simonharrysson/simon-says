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

/** The web's "open in the browser" route (lib/desktop/app-bridge.ts HANDOFF_PATH). */
export const HANDOFF_PATH = "/appen/webblasare";

/**
 * The page to open in the default browser instead of the app, or null. Two cases:
 * - our handoff link `/appen/webblasare?till=<path>` (calendar and Drive buttons in the app);
 * - Google's consent for Drive or calendar (`/auth/callback?…&atkomst=…`), which can't finish
 *   inside the app: the page it would return to opens in the browser instead.
 * Only paths on our origin come out of it.
 */
export function browserHandoff(url: string, origin: string): string | null {
  const u = parse(url);
  if (!u) return null;
  let path: string | null = null;
  if (u.origin === origin && u.pathname === HANDOFF_PATH) path = u.searchParams.get("till");
  else if (u.protocol === "https:" && (u.hostname.endsWith(".supabase.co") || u.hostname === "accounts.google.com")) {
    const back = parse(u.searchParams.get("redirect_to") ?? u.searchParams.get("redirect_uri") ?? "");
    if (back && back.origin === origin && back.searchParams.has("atkomst")) path = back.searchParams.get("next") ?? "/";
  }
  if (path === null) return null;
  if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\")) return `${origin}/`;
  const target = parse(`${origin}${path}`);
  return target && target.origin === origin ? target.href : `${origin}/`;
}

const OTHER_PERMISSIONS = ["clipboard-sanitized-write", "fullscreen", "notifications", "display-capture"];

/**
 * Permission requests the page may have, our origin only: the microphone (never the camera), the
 * screen/tab share (the web recorder's call sound until phase 2; the person picks in the macOS
 * picker), and a few harmless ones.
 */
export function mayGrant(permission: string, origin: string, requestingUrl: string, mediaTypes?: readonly string[]): boolean {
  if (!isOurs(requestingUrl, origin)) return false;
  if (permission === "media") return Array.isArray(mediaTypes) && mediaTypes.length > 0 && mediaTypes.every((t) => t === "audio");
  return OTHER_PERMISSIONS.includes(permission);
}

/**
 * Permission checks (navigator.permissions, device labels), our origin only. A check for "media"
 * often names no type ("unknown" or none); it is allowed then, so the microphone list shows names.
 * A check for the camera is refused, and a real camera request is refused in mayGrant anyway.
 */
export function mayCheck(permission: string, origin: string, requestingUrl: string, mediaType?: string): boolean {
  if (!isOurs(requestingUrl, origin)) return false;
  if (permission === "media") return mediaType === undefined || mediaType === "unknown" || mediaType === "audio";
  return OTHER_PERMISSIONS.includes(permission);
}
