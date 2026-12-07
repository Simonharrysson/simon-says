import type { SupabaseClient } from "@supabase/supabase-js";
import type { CDPSession, Page } from "@playwright/test";
import { APP_URL } from "../env";
import { ensureUser, expect, seedMeeting, test, type Fixtures, type SeededOrg } from "../fixtures";
import { sessionCookies } from "../session";
import { launchDesktop, quiet, report, signInDesktop, timeSwitch, type Desktop } from "./harness";

// How instant the signed-in app feels on a slow machine and network (docs/testing.md "Desktop
// app"): the top rail's hover, rapid switching between sections, and going into an organisation.
// The window runs at 4x CPU slowdown with 80 ms of added round trip (Chrome DevTools emulation),
// and the server pays a production-like database round trip (playwright.desktop.config.ts,
// e2e/fakes/slow-db.ts). Numbers go to test-results/desktop/speed-*.json; the checks are about
// structure (the last click wins, nothing waited on the server, no long task), with loose budgets.

test.skip(Boolean(process.env.DESKTOP_URL), "needs the local stack (no DESKTOP_URL)");
test.describe.configure({ retries: 0 });

const CPU = Number(process.env.E2E_CPU_SLOWDOWN ?? 4);
const RTT = Number(process.env.E2E_NET_RTT_MS ?? 80);

/** CPU and network emulation on the window (CDP). Null when the session can't be opened. */
async function throttle(desktop: Desktop): Promise<CDPSession | null> {
  try {
    const cdp = await desktop.app.context().newCDPSession(desktop.page);
    await cdp.send("Network.enable");
    await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: RTT, downloadThroughput: -1, uploadThroughput: -1 });
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU });
    return cdp;
  } catch (err) {
    console.warn(`speed: no throttling (${(err as Error).message})`);
    return null;
  }
}

/** A user in three föreningar (meetings, people) with a Privat space. */
async function seed(db: SupabaseClient, seedOrg: Fixtures["seedOrg"], email: string) {
  const me = await ensureUser(db, email);
  const orgs: SeededOrg[] = [];
  for (const name of ["Paddelklubben", "Schackklubben", "Körföreningen"]) {
    const org = await seedOrg({ name: `${name} ${Math.random().toString(36).slice(2, 6)}`, admin: email, people: ["Anna Berg", "Erik Lund"] });
    for (let i = 0; i < 3; i++) {
      await seedMeeting(db, org, { startedBy: email, daysAgo: i * 7 + 1, items: i === 0 ? [{ section: "decision", text: "Vi ses i maj" }, { section: "action", text: "Boka lokalen", owner: "Anna Berg" }] : [] });
    }
    orgs.push(org);
  }
  const space = (await db.from("orgs").insert({ name: "Privat", kind: "privat", created_by: me, share_transcript: false, summary_mode: "off" }).select("id").single()).data as { id: string };
  await db.from("org_members").insert({ org_id: space.id, user_id: me, role: "admin" });
  const ctx = (await db.from("contexts").insert({ org_id: space.id, name: "TDDE15" }).select("id").single()).data as { id: string };
  const rec = (await db.from("meetings").insert({ org_id: space.id, started_by: me, status: "done", context_id: ctx.id, ended_at: new Date().toISOString() }).select("id").single()).data as { id: string };
  await db.from("context_tasks").insert({ context_id: ctx.id, meeting_id: rec.id, text: "Läsa kap 4", mine: true });
  return { orgs };
}

async function start(db: SupabaseClient, seedOrg: Fixtures["seedOrg"], email: string) {
  const { orgs } = await seed(db, seedOrg, email);
  const desktop = await launchDesktop(APP_URL);
  await signInDesktop(desktop, await sessionCookies(email), "/hem");
  await expect(desktop.page.getByRole("heading", { level: 1, name: "Hem" })).toBeVisible();
  const cdp = await throttle(desktop);
  await desktop.page.waitForLoadState("networkidle");
  return { desktop, orgs, throttled: Boolean(cdp) };
}

/** Long tasks and slow input events from now on (read with `readPerf`). */
async function watchPerf(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __perf: { long: number[]; events: { name: string; ms: number }[]; frames: number[] }; __perfStop?: () => void };
    w.__perfStop?.();
    w.__perf = { long: [], events: [], frames: [] };
    const lt = new PerformanceObserver((l) => l.getEntries().forEach((e) => w.__perf.long.push(Math.round(e.duration))));
    lt.observe({ type: "longtask" });
    const ev = new PerformanceObserver((l) =>
      (l.getEntries() as PerformanceEventTiming[]).forEach((e) => w.__perf.events.push({ name: e.name, ms: Math.round(e.duration) })),
    );
    ev.observe({ type: "event", durationThreshold: 16 } as PerformanceObserverInit);
    let last = performance.now();
    let on = true;
    const frame = (t: number) => {
      w.__perf.frames.push(Math.round(t - last));
      last = t;
      if (on) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
    w.__perfStop = () => {
      on = false;
      lt.disconnect();
      ev.disconnect();
    };
  });
}

async function readPerf(page: Page) {
  return page.evaluate(() => {
    const w = window as unknown as { __perf: { long: number[]; events: { name: string; ms: number }[]; frames: number[] }; __perfStop?: () => void };
    w.__perfStop?.();
    const { long, events, frames } = w.__perf;
    const sorted = [...frames].sort((a, b) => a - b);
    return {
      longTasks: long.length,
      longestTaskMs: Math.max(0, ...long),
      slowEvents: events.length,
      worstEventMs: Math.max(0, ...events.map((e) => e.ms)),
      frames: frames.length,
      // A frame over 34 ms is at least one dropped at 60 Hz.
      droppedFrames: frames.filter((f) => f > 34).length,
      p95FrameMs: sorted[Math.floor(sorted.length * 0.95)] ?? 0,
    };
  });
}

test("hovering the top rail is smooth (no long tasks)", async ({ db, seedOrg, newEmail }) => {
  test.setTimeout(180_000);
  const { desktop, throttled } = await start(db, seedOrg, newEmail("speed-hover"));
  try {
    const { page } = desktop;
    const rail = page.getByRole("navigation", { name: "Huvudmeny" });
    const items = [rail.getByRole("link", { name: "Hem" }), rail.getByRole("link", { name: "Privat" }), rail.getByRole("button", { name: /Organisationer/ }), rail.getByRole("link", { name: "Konto" })];
    const centres = [];
    for (const item of items) {
      const b = (await item.boundingBox())!;
      centres.push({ x: b.x + b.width / 2, y: b.y + b.height / 2 });
    }
    await page.mouse.move(centres[0].x, centres[0].y + 200);
    await page.waitForTimeout(500);
    // Hover feedback: from the pointer entering an item to the first frame that shows it hovered
    // (its own background, or a hover pill that has arrived over it).
    await page.evaluate(() => {
      const w = window as unknown as { __hover: number[] };
      w.__hover = [];
      const rail = document.querySelector('nav[aria-label="Huvudmeny"]')!;
      let watching: { el: HTMLElement; t0: number } | null = null;
      const hovered = (el: HTMLElement) => {
        if (getComputedStyle(el).backgroundColor !== "rgba(0, 0, 0, 0)" && el.getAttribute("aria-current") !== "page") return true;
        const pill = rail.querySelector<HTMLElement>('[data-slider-mark="hover"]');
        if (!pill || Number(getComputedStyle(pill).opacity) < 0.9) return false;
        const a = pill.getBoundingClientRect();
        const b = el.getBoundingClientRect();
        return Math.abs(a.left - b.left) < 2 && Math.abs(a.width - b.width) < 2;
      };
      rail.addEventListener(
        "pointerover",
        (e) => {
          const el = (e.target as Element).closest<HTMLElement>("[data-slider-key]");
          if (!el || el.getAttribute("aria-current") === "page" || watching?.el === el) return;
          watching = { el, t0: performance.now() };
          const tick = () => {
            if (!watching || watching.el !== el) return;
            if (hovered(el)) {
              w.__hover.push(Math.round(performance.now() - watching.t0));
              watching = null;
            } else if (performance.now() - watching.t0 < 2_000) requestAnimationFrame(tick);
            else watching = null;
          };
          requestAnimationFrame(tick);
        },
        true,
      );
    });
    await watchPerf(page);
    // Back and forth along the rail, as a hand does: 8 sweeps, each in small steps.
    for (let sweep = 0; sweep < 8; sweep++) {
      const path = sweep % 2 ? [...centres].reverse() : centres;
      for (const c of path) await page.mouse.move(c.x, c.y, { steps: 6 });
    }
    await page.mouse.move(centres[0].x, centres[0].y + 200, { steps: 4 });
    await page.waitForTimeout(400);
    const perf = await readPerf(page);
    const hover = (await page.evaluate(() => (window as unknown as { __hover: number[] }).__hover)).sort((a, b) => a - b);
    const hoverFeedback = { samples: hover.length, medianMs: hover[Math.floor(hover.length / 2)] ?? null, maxMs: hover.at(-1) ?? null };
    report("speed-hover", { throttled, cpu: CPU, rttMs: RTT, hoverFeedback, ...perf });
    expect(perf.longestTaskMs, "a long task while hovering the rail").toBeLessThanOrEqual(50 * Math.max(1, CPU / 2));
    // Every hovered item shows it within a few frames (a trailing pill took over half a second).
    expect(hover.length).toBeGreaterThan(5);
    expect(hoverFeedback.maxMs!, JSON.stringify(hover)).toBeLessThan(100);
  } finally {
    await desktop.close();
  }
});

test("switching rapidly between Privat and Hem lands on the last click, at once", async ({ db, seedOrg, newEmail }) => {
  test.setTimeout(240_000);
  const { desktop, throttled } = await start(db, seedOrg, newEmail("speed-rapid"));
  try {
    const { page } = desktop;
    await page.waitForTimeout(2_000);

    /** 10 clicks, Privat and Hem in turn, `gap` ms apart; what showed and when. */
    const spam = async (gap: number) => {
      const t0 = Date.now();
      const result = await page.evaluate(async (gap) => {
        const rail = document.querySelector('nav[aria-label="Huvudmeny"]')!;
        const link = (name: string) => [...rail.querySelectorAll("a")].find((a) => a.textContent?.trim() === name)!;
        const shown: { at: number; h1: string }[] = [];
        let inert = 0;
        let busy = 0;
        let last = document.querySelector("h1")?.textContent ?? "";
        const t0 = performance.now();
        const obs = new MutationObserver(() => {
          const h1 = document.querySelector("h1")?.textContent ?? "";
          if (h1 !== last) shown.push({ at: Math.round(performance.now() - t0), h1: (last = h1) });
          if (document.querySelector("main [inert]")) inert++;
          if (document.querySelector('main [aria-busy="true"]')) busy++;
        });
        obs.observe(document.querySelector("main")!, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["inert", "aria-busy"] });
        const clicks: { at: number; name: string }[] = [];
        const names = ["Privat", "Hem", "Privat", "Hem", "Privat", "Hem", "Privat", "Hem", "Privat", "Hem"];
        for (const name of names) {
          clicks.push({ at: Math.round(performance.now() - t0), name });
          link(name).dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
          await new Promise((r) => setTimeout(r, gap));
        }
        // Each click "landed" when its page showed before the next click.
        const landed = clicks.filter((c, i) => {
          const next = clicks[i + 1]?.at ?? Infinity;
          return shown.some((s) => s.at >= c.at && s.at < next && s.h1 === c.name);
        }).length;
        const lastClick = clicks.at(-1)!;
        const deadline = performance.now() + 15_000;
        while (document.querySelector("h1")?.textContent !== lastClick.name && performance.now() < deadline) await new Promise((r) => setTimeout(r, 16));
        const settledMs = Math.round(performance.now() - t0 - lastClick.at);
        await new Promise((r) => setTimeout(r, 1500));
        obs.disconnect();
        return { landed, clicks: clicks.length, settledMs, final: location.pathname, h1: document.querySelector("h1")?.textContent, inertSeen: inert, busySeen: busy, shown };
      }, gap);
      await quiet(desktop);
      const rsc = desktop.log.since(t0).filter((r) => r.rsc);
      return { gap, ...result, shown: result.shown.map((s) => `${s.at}:${s.h1}`).join(" "), rscRequests: rsc.length, rscPaths: rsc.map((r) => r.path).join(" ") };
    };

    // Fresh copies (just rendered ahead), then copies older than 30 s (the usual case).
    const fresh = await spam(150);
    await page.waitForTimeout(35_000);
    const stale = await spam(150);
    report("speed-rapid", { throttled, cpu: CPU, rttMs: RTT, fresh, stale });
    for (const r of [fresh, stale]) {
      expect(r.final).toBe("/hem");
      expect(r.h1).toBe("Hem");
      // Every click shows its page before the next one (150 ms apart, 4x slower CPU).
      expect(r.landed, JSON.stringify(r)).toBeGreaterThanOrEqual(r.clicks - 1);
    }
  } finally {
    await desktop.close();
  }
});

test("an organisation's page is instant from the switcher and the list", async ({ db, seedOrg, newEmail }) => {
  test.setTimeout(240_000);
  const { desktop, orgs, throttled } = await start(db, seedOrg, newEmail("speed-org"));
  try {
    const { page } = desktop;
    const rail = page.getByRole("navigation", { name: "Huvudmeny" });
    // A moment on Hem (what idle-time prefetching gets): every org's page is rendered ahead
    // before anyone opens the switcher.
    await page.waitForTimeout(3_000);
    await quiet(desktop);
    const ahead = desktop.log.all.filter((r) => r.rsc && orgs.some((o) => r.path === `/orgs/${o.id}`));
    expect(new Set(ahead.map((r) => r.path)).size, JSON.stringify(ahead)).toBe(orgs.length);

    const viaSwitcher = async (org: SeededOrg) => {
      await rail.getByRole("button", { name: /Organisationer/ }).click();
      return timeSwitch(desktop, { link: page.locator(`[data-org-id="${org.id}"]`), heading: org.name, hoverMs: 250 });
    };
    const switcherFirst = await viaSwitcher(orgs[0]);
    const switcherSecond = await viaSwitcher(orgs[1]);
    await timeSwitch(desktop, { link: rail.getByRole("link", { name: "Hem" }), heading: "Hem" });
    const switcherWarm = await viaSwitcher(orgs[0]);

    // From Organisationer's list (/orgs): the row is hovered a moment, then clicked.
    await page.goto(new URL("/orgs", APP_URL).toString());
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.waitForTimeout(2_000);
    await quiet(desktop);
    const fromList = await timeSwitch(desktop, { link: page.locator("main").getByRole("link", { name: orgs[2].name }), heading: orgs[2].name, hoverMs: 100 });

    // A direct load of the page (a full page load: the server's time).
    const direct: number[] = [];
    for (let i = 0; i < 2; i++) {
      const t0 = Date.now();
      await page.goto(new URL(orgs[1].url, APP_URL).toString());
      await expect(page.getByRole("heading", { level: 1, name: orgs[1].name })).toBeVisible();
      direct.push(Date.now() - t0);
    }
    report("speed-org", { throttled, cpu: CPU, rttMs: RTT, switcherFirst, switcherSecond, switcherWarm, fromList, directLoadMs: direct });
    for (const t of [switcherFirst, switcherSecond, switcherWarm, fromList]) {
      // Shown from memory: no request to the server waited on, and well under a second.
      expect(t.rscNavigations, JSON.stringify(t)).toBe(0);
      expect(t.readyMs, JSON.stringify(t)).toBeLessThan(600);
      expect(t.cls).toBeLessThan(0.05);
    }
  } finally {
    await desktop.close();
  }
});

test("an organisation's page older than 30 s is usable at once; its live controls within a round trip", async ({ db, seedOrg, newEmail }) => {
  test.setTimeout(240_000);
  const { desktop, orgs, throttled } = await start(db, seedOrg, newEmail("speed-old"));
  try {
    const { page } = desktop;
    const rail = page.getByRole("navigation", { name: "Huvudmeny" });
    // Rendered ahead shortly after the load, then left to go over 30 s old (next still keeps it).
    await page.waitForTimeout(3_000);
    await quiet(desktop);
    await page.waitForTimeout(32_000);
    const org = orgs[0];
    await rail.getByRole("button", { name: /Organisationer/ }).click();
    await page.evaluate((name) => {
      type Seen = { shownMs: number; heldMs: number; liveMs: number; linksHeldWhileGated: number; linksHeldAtShow: number };
      const w = window as unknown as { __old: Promise<Seen> };
      w.__old = new Promise<Seen>((resolve, reject) => {
        let t0 = -1;
        const seen: Seen = { shownMs: -1, heldMs: -1, liveMs: -1, linksHeldWhileGated: 0, linksHeldAtShow: 0 };
        document.addEventListener("click", () => (t0 = performance.now()), { capture: true, once: true });
        // Links in the page that aren't the live controls (the tabs, the meeting cards): held ones.
        const heldLinks = () => [...document.querySelectorAll("main a[href]")].filter((a) => !a.closest("[data-live-gate]") && a.closest("[inert]")).length;
        const deadline = setTimeout(() => reject(new Error(`not settled: ${JSON.stringify(seen)}`)), 30_000);
        const tick = () => {
          if (t0 >= 0) {
            const now = Math.round(performance.now() - t0);
            const h1 = document.querySelector("h1")?.textContent ?? "";
            const gate = document.querySelector("main [data-live-gate]");
            if (seen.shownMs < 0 && h1.includes(name) && gate) {
              seen.shownMs = now;
              seen.linksHeldAtShow = heldLinks();
            }
            if (seen.shownMs >= 0) {
              const held = gate?.hasAttribute("inert") ?? false;
              if (held) {
                if (seen.heldMs < 0) seen.heldMs = now;
                seen.linksHeldWhileGated = Math.max(seen.linksHeldWhileGated, heldLinks());
              } else if (seen.heldMs >= 0) {
                seen.liveMs = now;
                clearTimeout(deadline);
                return resolve(seen);
              } else if (now - seen.shownMs > 3_000) {
                // Never held: the copy was not taken for old (nothing to wait for).
                clearTimeout(deadline);
                return resolve(seen);
              }
            }
          }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
    }, org.name);
    const t0 = Date.now();
    await page.locator(`[data-org-id="${org.id}"]`).click();
    const seen = await page.evaluate(() => (window as unknown as { __old: Promise<Record<string, number>> }).__old);
    await quiet(desktop);
    const rsc = desktop.log.since(t0).filter((r) => r.rsc);
    const result = { ...seen, liveAfterShownMs: seen.liveMs - seen.shownMs, rscRequests: rsc.length, rscPaths: rsc.map((r) => r.path).join(" ") };
    report("speed-old-org", { throttled, cpu: CPU, rttMs: RTT, ...result });
    // Shown from memory, at once, with every link working.
    expect(seen.shownMs, JSON.stringify(result)).toBeLessThan(600);
    expect(seen.linksHeldAtShow, JSON.stringify(result)).toBe(0);
    expect(seen.linksHeldWhileGated, JSON.stringify(result)).toBe(0);
    // It was taken for old (refreshed as it showed), and its live controls came back within about
    // a server round trip (the render with a 30 ms database and 80 ms network, on a 4x slower CPU).
    expect(seen.heldMs, JSON.stringify(result)).toBeGreaterThanOrEqual(0);
    expect(rsc.some((r) => r.path === `/orgs/${org.id}`), JSON.stringify(result)).toBe(true);
    expect(seen.liveMs - seen.shownMs, JSON.stringify(result)).toBeLessThan(1_500);
  } finally {
    await desktop.close();
  }
});
