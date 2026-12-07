// A navigation that runs no view transition (components/ui/AppLink.tsx `viewTransition={false}`,
// the organisation switcher) is about to land: the page rises in on its own instead
// (components/motion/PageEntrance.tsx). Browser only, no imports.

let pending = false;

/**
 * A plain navigation to `href` starts now. One that stays on this page (the section already
 * showing, another query) is no page change: the flag is cleared instead, so it can never be
 * taken by a later navigation that does run a view transition.
 */
export function markPlainNav(href: string): void {
  pending = typeof window === "undefined" || new URL(href, window.location.href).pathname !== window.location.pathname;
}

/** Did a plain navigation just land? (Answers once.) */
export function takePlainNav(): boolean {
  const was = pending;
  pending = false;
  return was;
}
