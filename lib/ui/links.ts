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

// Pages that may be rendered ahead of a click with their data (checked to only read on GET): the
// top rail's sections and an org's own page (any tab). Every other link warms only its loading
// state. Not /privat: its first visit creates the user's Privat space (lib/privat/space.ts), which
// would also end "brand new" (Hem sends a brand-new user to Organisationer).
const DATA_PREFETCH = /^\/(hem|installningar|orgs|orgs\/[0-9a-f-]{36})(\?[^#]*)?$/i;

/**
 * May this client route be prefetched with its data (a full render, kept by the router for
 * staleTimes.static), not only its loading state? Only the pages above.
 */
export function mayPrefetchData(href: string | undefined | null): href is string {
  return isClientRoute(href) && DATA_PREFETCH.test(href);
}
