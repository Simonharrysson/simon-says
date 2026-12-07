// A navigation that runs no view transition (components/ui/AppLink.tsx `viewTransition={false}`,
// the organisation switcher) is about to land: the page rises in on its own instead
// (components/motion/PageEntrance.tsx). Browser only, no imports.

let pending = false;

/** A plain navigation starts now. */
export function markPlainNav(): void {
  pending = true;
}

/** Did a plain navigation just land? (Answers once.) */
export function takePlainNav(): boolean {
  const was = pending;
  pending = false;
  return was;
}
