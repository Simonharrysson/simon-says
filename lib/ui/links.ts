// Which in-app links navigate client-side (next/link: the header stays, the route's skeleton
// shows at once, prefetch) and which stay full page loads. Pure.
//
// Full loads, on purpose:
// - route handlers (/api, /auth, /sprak) and the login (OAuth redirects);
// - /meetings/…: the start screen and the live page own the microphone. Entering and leaving
//   them with a real page load guarantees the recorder is torn down (LiveMeeting itself leaves
//   with window.location.assign for the same reason);
// - /join and /mejl: reached from invite and email links, with their own sign-in flows;
// - /appen: the Mac app's sign-in and its "open in the browser" handoff (a route handler).

const FULL_LOAD = /^\/(api|auth|sprak|login|meetings|join|mejl|appen)(\/|\?|#|$)/;

/** Same-origin app route that may use client-side navigation. */
export function isClientRoute(href: string | undefined | null): href is string {
  if (!href || !href.startsWith("/") || href.startsWith("//")) return false;
  return !FULL_LOAD.test(href);
}

// Pages whose GET does something besides reading: never rendered ahead of a click. /privat
// creates the user's Privat space on the first visit (lib/privat/space.ts), which would also end
// "brand new" (Hem sends a brand-new user to Organisationer).
const NO_DATA_PREFETCH = /^\/privat(\?|#|$)/;

/**
 * May this client route be prefetched with its data (a full render, kept by the router for
 * staleTimes.static), not only its loading state? Every client route reads only, except the ones
 * above.
 */
export function mayPrefetchData(href: string | undefined | null): href is string {
  return isClientRoute(href) && !NO_DATA_PREFETCH.test(href);
}
