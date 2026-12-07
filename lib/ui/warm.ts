// Rendering pages ahead of a click (a full prefetch: the page with its data, kept by the router
// for staleTimes.static) without ever getting in the way of input: in idle time, one page per idle
// slot, and each page at most once per `every` ms (a refresh clears the router's cache, so the
// warm links ask again; this keeps that from multiplying into server renders). Browser only.

/** When each href was last rendered ahead (this tab's clock). */
const warmedAt = new Map<string, number>();

/** The top rail's sections: rendered ahead again after a refresh at most this often. */
export const REWARM_MS = 30_000;

/** Runs `fn` when the main thread is idle (at most `timeout` ms later). Returns a cancel. */
export function whenIdle(fn: () => void, timeout = 1_000): () => void {
  if (typeof window !== "undefined" && typeof window.requestIdleCallback === "function") {
    const id = window.requestIdleCallback(fn, { timeout });
    return () => window.cancelIdleCallback(id);
  }
  // No idle callbacks (Safari before 18.4): soon after, outside the current task.
  const id = setTimeout(fn, 50);
  return () => clearTimeout(id);
}

/** Should `href` be rendered ahead now (not done within `every` ms)? Marks it done if so. */
export function claimWarm(href: string, now: number, every = REWARM_MS): boolean {
  if (now - (warmedAt.get(href) ?? -Infinity) < every) return false;
  warmedAt.set(href, now);
  return true;
}

/**
 * Renders `hrefs` ahead in idle time, one per idle slot, after `delay` ms, skipping any done
 * within `every` ms. Returns a cancel (what is already asked for stays asked for).
 */
export function warmInIdle(hrefs: string[], prefetch: (href: string) => void, opts: { delay?: number; every?: number } = {}): () => void {
  let cancelIdle: () => void = () => {};
  let stopped = false;
  const queue = [...hrefs];
  const next = () => {
    if (stopped) return;
    // A hidden tab renders nothing ahead: it waits until it is shown again (the caller re-runs).
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    const href = queue.shift();
    if (href === undefined) return;
    if (claimWarm(href, Date.now(), opts.every)) prefetch(href);
    cancelIdle = whenIdle(next);
  };
  const timer = setTimeout(() => (cancelIdle = whenIdle(next)), opts.delay ?? 0);
  return () => {
    stopped = true;
    clearTimeout(timer);
    cancelIdle();
  };
}

/** Test only. */
export function resetWarm(): void {
  warmedAt.clear();
}
