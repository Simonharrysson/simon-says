import type { SupabaseClient } from "@supabase/supabase-js";
import { APP_URL } from "../env";
import { ensureUser, expect, seedMeeting, test, type Fixtures } from "../fixtures";
import { sessionCookies } from "../session";
import { launchDesktop, readDom, report, shot, signInDesktop, timeSwitch, type SwitchTiming } from "./harness";

// The Mac app, end to end (docs/testing.md "Desktop app"): it launches, a signed-in Hem renders in
// its window, and the top rail's sections switch. The switch timings (and the requests each one
// made) are written to test-results/desktop/timings.json.

const external = process.env.DESKTOP_URL;
const URL_UNDER_TEST = external ?? APP_URL;

test("launches and shows the sign-in when signed out @signed-out", async () => {
  const desktop = await launchDesktop(URL_UNDER_TEST);
  try {
    const { page, app } = desktop;
    await expect(page).toHaveURL(/\/login/);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    // The renderer is locked down (desktop/README.md "Hardening") and gets only the bridge.
    expect(await page.evaluate(() => typeof (window as unknown as { require?: unknown }).require)).toBe("undefined");
    expect(await page.evaluate(() => (window as unknown as { simonSays?: { isApp: boolean } }).simonSays?.isApp)).toBe(true);
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
    await shot(page, "signed-out");
    expect((await readDom(page)).url).toContain("/login");
  } finally {
    await desktop.close();
  }
});

test.describe("signed in", () => {
  test.skip(Boolean(external), "signed-in runs need the local stack (no DESKTOP_URL)");

  /** A user with a förening (meetings, a task of theirs) and a Privat space with one task. */
  async function seedUser(db: SupabaseClient, seedOrg: Fixtures["seedOrg"], email: string) {
    const me = await ensureUser(db, email);
    const org = await seedOrg({ name: "Paddelklubben", admin: email, people: ["Anna Berg", "Erik Lund"] });
    await db.from("people").insert({ org_id: org.id, name: "Testa Testsson", role: "Kassör", member_user_id: me });
    for (let i = 0; i < 4; i++) {
      await seedMeeting(db, org, {
        startedBy: email,
        daysAgo: i * 7 + 1,
        items: i === 0 ? [{ section: "decision", text: "Vi paddlar i maj" }, { section: "action", text: "Boka lokalen", owner: "Kassör" }] : [],
      });
    }
    const space = (await db.from("orgs").insert({ name: "Privat", kind: "privat", created_by: me, share_transcript: false, summary_mode: "off" }).select("id").single()).data as { id: string };
    await db.from("org_members").insert({ org_id: space.id, user_id: me, role: "admin" });
    const ctx = (await db.from("contexts").insert({ org_id: space.id, name: "TDDE15" }).select("id").single()).data as { id: string };
    const rec = (await db.from("meetings").insert({ org_id: space.id, started_by: me, status: "done", context_id: ctx.id, ended_at: new Date().toISOString() }).select("id").single()).data as { id: string };
    await db.from("context_tasks").insert({ context_id: ctx.id, meeting_id: rec.id, text: "Läsa kap 4", mine: true });
    return { me, org };
  }
  async function signedInDesktop(db: SupabaseClient, seedOrg: Fixtures["seedOrg"], email: string) {
    const seeded = await seedUser(db, seedOrg, email);
    const desktop = await launchDesktop(URL_UNDER_TEST);
    await signInDesktop(desktop, await sessionCookies(email), "/hem");
    return { desktop, ...seeded };
  }

  test("Hem renders signed in", async ({ db, seedOrg, newEmail }) => {
    const { desktop } = await signedInDesktop(db, seedOrg, newEmail("desktop"));
    try {
      const { page } = desktop;
      await expect(page.getByRole("heading", { level: 1, name: "Hem" })).toBeVisible();
      await expect(page.getByText("Boka lokalen").first()).toBeVisible();
      await expect(page.getByRole("navigation", { name: "Huvudmeny" })).toBeVisible();
      await shot(page, "hem");
      const dom = await readDom(page);
      expect(dom.h1).toBe("Hem");
      expect(dom.aria).toContain("Boka lokalen");
    } finally {
      await desktop.close();
    }
  });

  test("the top rail switches sections (timings)", async ({ db, seedOrg, newEmail }) => {
    test.setTimeout(240_000);
    const { desktop, org } = await signedInDesktop(db, seedOrg, newEmail("desktop-nav"));
    try {
      const { page } = desktop;
      const rail = page.getByRole("navigation", { name: "Huvudmeny" });
      await expect(page.getByText("Boka lokalen").first()).toBeVisible();
      // A person reads the page a moment before moving on (viewport prefetches happen then).
      await page.waitForLoadState("networkidle");
      await page.waitForTimeout(1_000);

      const toOrg = async (): Promise<SwitchTiming> => {
        await rail.getByRole("button", { name: /Organisationer/ }).click();
        return timeSwitch(desktop, { link: page.locator(`[data-org-id="${org.id}"]`), heading: org.name });
      };
      const round = async () => ({
        privat: await timeSwitch(desktop, { link: rail.getByRole("link", { name: "Privat" }), heading: "Privat", text: "TDDE15" }),
        org: await toOrg(),
        konto: await timeSwitch(desktop, { link: rail.getByRole("link", { name: "Konto" }), heading: "Ditt konto" }),
        hem: await timeSwitch(desktop, { link: rail.getByRole("link", { name: "Hem" }), heading: "Hem", text: "Boka lokalen" }),
      });

      const first = await round();
      await shot(page, "after-first-round");
      const revisit = await round();
      // Past the router's 30 s window (next.config.ts staleTimes.dynamic): the usual case, someone
      // who stayed on a page a while.
      await page.waitForTimeout(35_000);
      const later = await round();

      const timings = { url: URL_UNDER_TEST, prod: Boolean(process.env.E2E_PROD), label: process.env.DESKTOP_LABEL ?? "run", first, revisit, later };
      report("timings", timings);
      for (const r of [first, revisit, later]) for (const t of Object.values(r)) expect(t.readyMs).toBeGreaterThanOrEqual(0);
    } finally {
      await desktop.close();
    }
  });
});
