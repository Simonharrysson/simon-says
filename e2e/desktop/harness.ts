import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron, type ElectronApplication, type Locator, type Page } from "@playwright/test";

// The native test harness (docs/testing.md "Desktop app"): the real Mac app (desktop/, Electron)
// driven by Playwright, pointed at a local server or any URL. Helpers to sign in a test user, take
// screenshots, read the page and time a navigation with the requests it made.

export const DESKTOP_DIR = fileURLToPath(new URL("../../desktop/", import.meta.url));
export const OUT = "test-results/desktop";

export interface Desktop {
  app: ElectronApplication;
  /** The main window. */
  page: Page;
  /** Requests the window made, in order (see `requests`). */
  log: RequestLog;
  close: () => Promise<void>;
}

/**
 * Launches the app at `url` (SIMON_SAYS_URL) with its own temporary data folder: no cookies,
 * window state or single-instance lock shared with an installed app, and no simonsays://
 * registration (desktop/src/config.ts `testHarness`). Needs `desktop/out` (`npm --prefix desktop
 * run build`; `npm run e2e:desktop` builds it).
 */
export async function launchDesktop(url: string): Promise<Desktop> {
  if (!existsSync(join(DESKTOP_DIR, "out", "main.js"))) throw new Error("desktop/out is missing: run `npm --prefix desktop run build` first");
  const electron = createRequire(join(DESKTOP_DIR, "package.json"))("electron") as unknown as string;
  const userData = mkdtempSync(join(tmpdir(), "simon-says-e2e-"));
  const cleanUp = () => rmSync(userData, { recursive: true, force: true });
  let app: ElectronApplication;
  try {
    app = await _electron.launch({
    executablePath: electron,
    // Linux CI runners can't use Chromium's setuid sandbox; the renderer's own sandbox stays on.
    args: [...(process.platform === "linux" ? ["--no-sandbox"] : []), DESKTOP_DIR],
    env: { ...process.env, SIMON_SAYS_URL: url, SIMON_SAYS_E2E: "1", SIMON_SAYS_USER_DATA: userData } as Record<string, string>,
    timeout: 60_000,
    });
  } catch (err) {
    cleanUp();
    throw err;
  }
  const actual = await app.evaluate(({ app }) => app.getPath("userData")).catch(() => null);
  if (actual !== userData) {
    await app.close().catch(() => undefined);
    cleanUp();
    throw new Error(`desktop: the app did not take the test data folder (${actual})`);
  }
  let page: Page;
  try {
    page = await app.firstWindow();
  } catch (err) {
    await app.close().catch(() => undefined);
    cleanUp();
    throw err;
  }
  const log = requests(page);
  return {
    app,
    page,
    log,
    close: async () => {
      await app.close().catch(() => undefined);
      cleanUp();
    },
  };
}

/** Signs the app's window in: cookies in its session (e2e/session.ts makes them), then `next`. */
export async function signInDesktop(desktop: Desktop, cookies: Parameters<ReturnType<ElectronApplication["context"]>["addCookies"]>[0], next = "/hem") {
  await desktop.app.context().addCookies(cookies);
  await desktop.page.goto(new URL(next, desktop.page.url()).toString());
}

/** A screenshot of the window's page, into test-results/desktop/<name>.png. */
export async function shot(page: Page, name: string): Promise<string> {
  mkdirSync(OUT, { recursive: true });
  const path = join(OUT, `${name}.png`);
  await page.screenshot({ path });
  return path;
}

/** What the window shows, as text: URL, title, the h1 and the main area's accessibility tree. */
export async function readDom(page: Page, scope: Locator = page.locator("main")) {
  return {
    url: page.url(),
    title: await page.title(),
    h1: await page.locator("h1").first().textContent({ timeout: 5_000 }).catch(() => null),
    aria: await scope.ariaSnapshot({ timeout: 5_000 }).catch(() => ""),
  };
}

export interface LoggedRequest {
  at: number;
  method: string;
  path: string;
  /** A React Server Components request (a client navigation, refresh or prefetch). */
  rsc: boolean;
  /**
   * A router prefetch of the loading state (next-router-prefetch). Next's full prefetch (with data)
   * carries no header of its own: it looks like a navigation, so tell them apart by timing.
   */
  prefetch: boolean;
  /** A server action (next-action). */
  action: boolean;
}

export interface RequestLog {
  all: LoggedRequest[];
  /** Requests from `since` (a Date.now()) on. */
  since: (since: number) => LoggedRequest[];
  /** Requests started and not yet finished or failed. */
  inFlight: () => number;
}

/** Every request the page makes, to our own origin, classified (RSC navigation, prefetch, action). */
export function requests(page: Page): RequestLog {
  const all: LoggedRequest[] = [];
  const open = new Set<unknown>();
  const done = (req: unknown) => open.delete(req);
  page.on("requestfinished", done);
  page.on("requestfailed", done);
  page.on("request", (req) => {
    const u = new URL(req.url());
    if (u.protocol !== "http:" && u.protocol !== "https:") return;
    if (u.pathname.startsWith("/_next/static/") || u.pathname.startsWith("/_next/image")) return;
    const h = req.headers();
    open.add(req);
    all.push({
      at: Date.now(),
      method: req.method(),
      path: u.pathname + u.search.replace(/_rsc=[^&]*&?/, "").replace(/\?$/, ""),
      rsc: h["rsc"] === "1" || u.searchParams.has("_rsc"),
      prefetch: Boolean(h["next-router-prefetch"]),
      action: Boolean(h["next-action"]),
    });
  });
  return { all, since: (t) => all.filter((r) => r.at >= t), inFlight: () => open.size };
}

export interface SwitchTiming {
  /** Click to the first frame that shows anything of the new view (a skeleton counts). */
  feedbackMs: number;
  /** Click to the new view with its data: the h1, no skeleton or busy region, `text` if given. */
  readyMs: number;
  /**
   * RSC requests the view waited on: started between the click and the view being ready (a full
   * prefetch made in that window counts too, so this never under-counts).
   */
  rscNavigations: number;
  /** RSC requests after the view was ready: background refreshes and warming the next views. */
  background: number;
  /** Every request to the site while the switch settled. */
  requests: number;
  /** Cumulative layout shift from the click until the network was quiet (0 is the goal). */
  cls: number;
}

/**
 * Times one switch: `click` runs, the page's own clock starts at the click (a capture listener) and
 * stops at the first frame showing the target ready (`heading` in the h1, no skeleton, no
 * aria-busy, `text` somewhere in main). Requests are counted from the click until the network is
 * quiet. `hover` first, as a mouse does (that is when intent prefetches start).
 */
export async function timeSwitch(
  desktop: Desktop,
  target: { link: Locator; heading: string; text?: string; hoverMs?: number },
): Promise<SwitchTiming> {
  const { page, log } = desktop;
  await target.link.hover();
  await page.waitForTimeout(target.hoverMs ?? 150);
  // Installed (and awaited) before the click, so the page's clock can never miss it.
  type Watch = { feedbackMs: number; readyMs: number };
  await page.evaluate(
    ([heading, text]) => {
      (window as unknown as { __switch: Promise<Watch> }).__switch = new Promise<Watch>((resolve, reject) => {
        let t0 = -1;
        let feedback = -1;
        const startH1 = document.querySelector("h1")?.textContent?.trim();
        document.addEventListener("click", () => (t0 = performance.now()), { capture: true, once: true });
        // Layout shift from the click on (the swap and any background refresh), read after it settles.
        const w = window as unknown as { __switchCls: number; __switchClsObs?: PerformanceObserver };
        w.__switchCls = 0;
        w.__switchClsObs?.disconnect();
        w.__switchClsObs = new PerformanceObserver((list) => {
          for (const e of list.getEntries() as unknown as { value: number; hadRecentInput: boolean }[]) if (!e.hadRecentInput) w.__switchCls += e.value;
        });
        w.__switchClsObs.observe({ type: "layout-shift" });
        const deadline = setTimeout(() => {
          const busy = document.querySelector('main [aria-busy="true"], main [data-slot="skeleton"]');
          const h1 = document.querySelector("h1")?.textContent?.trim();
          reject(new Error(`not ready: ${heading} (h1 "${h1}", ${location.pathname}${location.search}, busy: ${busy ? busy.outerHTML.slice(0, 300) : "none"})`));
        }, 30_000);
        const tick = () => {
          if (t0 >= 0) {
            const main = document.querySelector("main");
            const h1 = document.querySelector("h1")?.textContent?.trim();
            const busy = Boolean(main?.querySelector('[aria-busy="true"], [data-slot="skeleton"]'));
            const now = performance.now() - t0;
            if (feedback < 0 && (busy || h1 !== startH1)) feedback = now;
            // includes: an org's h1 starts with its mark (a letter when it has no logo).
            if (h1?.includes(heading) && !busy && (!text || main?.textContent?.includes(text))) {
              clearTimeout(deadline);
              return resolve({ feedbackMs: Math.round(feedback < 0 ? now : feedback), readyMs: Math.round(now) });
            }
          }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
    },
    [target.heading, target.text ?? ""] as const,
  );
  const t0 = Date.now();
  await target.link.click();
  const inPage = await page.evaluate(() => (window as unknown as { __switch: Promise<Watch> }).__switch);
  await quiet(desktop);
  const reqs = log.since(t0);
  const cls = await page.evaluate(() => {
    const w = window as unknown as { __switchCls: number; __switchClsObs?: PerformanceObserver };
    w.__switchClsObs?.disconnect();
    return Math.round(w.__switchCls * 1000) / 1000;
  });
  return {
    ...inPage,
    cls,
    rscNavigations: reqs.filter((r) => r.rsc && r.at <= t0 + inPage.readyMs).length,
    background: reqs.filter((r) => r.rsc && r.at > t0 + inPage.readyMs).length,
    requests: reqs.length,
  };
}

/**
 * Waits until the window has nothing in flight and has started no request for `ms` (at most `max`). A client navigation never
 * changes the page's load state, so Playwright's "networkidle" can't tell once a page has loaded.
 */
export async function quiet(desktop: Desktop, ms = 800, max = 15_000): Promise<void> {
  const until = Date.now() + max;
  for (;;) {
    const last = desktop.log.all.at(-1)?.at ?? 0;
    const idle = Date.now() - last;
    if (idle >= ms && desktop.log.inFlight() === 0) return;
    if (Date.now() > until) {
      console.warn(`desktop: never quiet within ${max} ms (${desktop.log.inFlight()} in flight)`);
      return;
    }
    await desktop.page.waitForTimeout(Math.max(50, ms - idle));
  }
}

/** Writes `report` to test-results/desktop/<name>.json and prints it. */
export function report(name: string, data: unknown): void {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, `${name}.json`), JSON.stringify(data, null, 2));
  console.log(`${name}: ${JSON.stringify(data, null, 2)}`);
}
