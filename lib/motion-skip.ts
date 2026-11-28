// A page-navigation view transition the browser skips (the viewport changed size mid-transition:
// a phone rotated, the address bar collapsed, a full-page screenshot) is not an error: the page
// simply changes without the crossfade. React ignores exactly "Transition was aborted because of
// invalid state", but current Chrome adds the reason (". Viewport size changed"), so React reports
// it as an uncaught error (and Next's dev overlay shows "1 Issue"). Pure, so it can be tested.

const SKIPPED = [
  /^Transition was aborted because of invalid state\b/,
  /^Skipping view transition because\b/,
  /^View transition was skipped because\b/,
];

/** A skipped or aborted view transition (DOMException InvalidStateError), nothing else. */
export function isSkippedViewTransition(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const e = error as { name?: unknown; message?: unknown };
  return e.name === "InvalidStateError" && typeof e.message === "string" && SKIPPED.some((re) => re.test(e.message as string));
}
