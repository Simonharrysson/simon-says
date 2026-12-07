// Rendering pages ahead of a click (a full prefetch: the page with its data, kept by the router
// for staleTimes.static) without ever getting in the way of input: in idle time, one page per idle
// slot, and each page at most once per `every` ms (a refresh clears the router's cache, so the
// warm links ask again; this keeps that from multiplying into server renders). Browser only.

/** When each href was last rendered ahead (this tab's clock). */
const warmedAt = new Map<string, number>();

/** The top rail's sections: rendered ahead again after a refresh at most this often. */
export const REWARM_MS = 30_000;

/** Organisations' pages: each rendered ahead at most this often (as long as next keeps one, 5 min). */
export const ORG_REWARM_MS = 5 * 60_000;

/**
 * Is the connection one where nothing should be fetched ahead of a click (Data Saver on, or a 2g
 * link)? Then only intent (hover, focus, touch) prefetches.
 */
export function lowData(): boolean {
  if (typeof navigator === "undefined") return false;
  const c = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  return Boolean(c?.saveData) || /(^|-)2g$/.test(c?.effectiveType ?? "");
}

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

/** How long until `href` may be rendered ahead again (0: now). */
function waitFor(href: string, now: number, every: number): number {
  return Math.max(0, every - (now - (warmedAt.get(href) ?? -Infinity)));
}

/**
 * Renders `hrefs` ahead in idle time, one per idle slot, after `delay` ms, skipping any done
 * within `every` ms. With `retry`, one skipped that way is rendered ahead as soon as its interval
 * ends (a refresh cleared the router's cache meanwhile: the page is never left cold). One `skip`
 * says no to is neither rendered ahead nor counted as done. Nothing on
 * a low-data connection (`lowData`). Returns a cancel (what is already asked for stays asked for).
 */
export function warmInIdle(
  hrefs: string[],
  prefetch: (href: string) => void,
  opts: { delay?: number; every?: number; retry?: boolean; skip?: (href: string) => boolean } = {},
): () => void {
  if (lowData()) return () => {};
  const every = opts.every ?? REWARM_MS;
  let cancelIdle: () => void = () => {};
  let cancelRetry: () => void = () => {};
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const queue = [...hrefs];
  const skipped: string[] = [];
  const next = () => {
    if (stopped) return;
    // A hidden tab renders nothing ahead: it waits until it is shown again (the caller re-runs).
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    const href = queue.shift();
    if (href === undefined) {
      if (opts.retry && skipped.length) {
        const now = Date.now();
        const wait = Math.min(...skipped.map((h) => waitFor(h, now, every)));
        retryTimer = setTimeout(() => (cancelRetry = warmInIdle(skipped, prefetch, { every, retry: true, skip: opts.skip })), wait + 50);
      }
      return;
    }
    // `skip`: not now (the page on screen), and not counted as rendered ahead either.
    if (opts.skip?.(href)) {
      cancelIdle = whenIdle(next);
      return;
    }
    if (claimWarm(href, Date.now(), every)) prefetch(href);
    else skipped.push(href);
    cancelIdle = whenIdle(next);
  };
  const timer = setTimeout(() => (cancelIdle = whenIdle(next)), opts.delay ?? 0);
  return () => {
    stopped = true;
    clearTimeout(timer);
    clearTimeout(retryTimer);
    cancelIdle();
    cancelRetry();
  };
}

/** Test only. */
export function resetWarm(): void {
  warmedAt.clear();
}
