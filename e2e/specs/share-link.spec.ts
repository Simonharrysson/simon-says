import { randomUUID } from "node:crypto";
import type { Browser, Page } from "@playwright/test";
import { auditBorders, formatOffenders } from "../border-audit";
import { APP_URL } from "../env";
import { expect, expectAccessible, guardContext, seedMeeting, test } from "../fixtures";

// The read-only share link (0092): on a finished meeting's page "Dela" → "Dela läsbar länk" gives a
// link; signed out, it shows the protocol (title, date, who was there, the lines) and nothing else:
// no transcript, no summary, no edit controls, no ids. "Sluta dela" ends it at once: the same link is
// then a quiet 404. Fictional data.

const must = <T>(what: string, r: { data: T; error: { message: string } | null }): T => {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r.data;
};

const GIST = "Styrelsen gick igenom vårens planer i lugn takt.";
const SAID = "Det här sades bara i rummet, aldrig i protokollet";

/** A signed-out browser (no cookies at all), the same size as the test's page. */
async function strangerPage(browser: Browser, blocked: string[], like: Page): Promise<Page> {
  const context = await browser.newContext({
    baseURL: APP_URL,
    locale: "sv-SE",
    timezoneId: "Europe/Stockholm",
    storageState: { cookies: [], origins: [] },
    viewport: like.viewportSize() ?? undefined,
  });
  await guardContext(context, blocked, {});
  return context.newPage();
}

test("Dela läsbar länk: signed out, the link shows the protocol only; Sluta dela ends it @phone", async ({ page, db, seedOrg, browser, blocked }) => {
  const org = await seedOrg({ people: ["Anna Berg", "Erik Lund"] });
  const m = await seedMeeting(db, org, {
    items: [
      { section: "decision", text: "Vårfesten blir 12 april" },
      { section: "action", text: "Boka festlokalen", owner: "Anna Berg" },
    ],
  });
  must("title", await db.from("meetings").update({ title: "Styrelsemöte april" }).eq("id", m.id));
  must("attendees", await db.from("note_items").insert({ meeting_id: m.id, id: "att", section: "attendees", text: "Närvarande: Anna Berg, Erik Lund", position: 0 }));
  // What must never reach the link: the AI summary and the transcript.
  must(
    "summary",
    await db.from("meeting_ai_summaries").insert({
      meeting_id: m.id,
      summary: {
        v: 1,
        locale: "sv",
        title: "Sammanfattningens egen rubrik",
        gist: GIST,
        topics: [{ name: "Vårfesten", minutes: 9, bullets: ["Lokalen diskuterades länge."] }],
        decisions: ["Vårfesten blir 12 april"],
        tasks: [],
        openQuestions: ["Vem håller i musiken?"],
        talk: [{ name: "Anna Berg", pct: 70 }, { name: "Erik Lund", pct: 30 }],
        durationSeconds: 1800,
        generatedAt: "2026-11-24T18:00:00.000Z",
      },
    }),
  );
  const session = `el-${randomUUID()}`;
  must("session", await db.from("el_sessions").insert({ id: session, meeting_id: m.id, max_seconds: 3600 }));
  must(
    "segment",
    await db.from("segments").insert({ meeting_id: m.id, el_session_id: session, segment_index: 0, run_index: 0, speaker: "speaker_0", text: SAID, start_ms: 1000, end_ms: 4000, tick_no: 1 }),
  );
  const adminId = (must("admin", await db.from("org_members").select("user_id").eq("org_id", org.id).eq("role", "admin").single()) as { user_id: string }).user_id;
  const personIds = (must("people", await db.from("people").select("id").eq("org_id", org.id)) as { id: string }[]).map((p) => p.id);

  // 1. Create the link on the meeting's page.
  await page.goto(`/orgs/${org.id}/mote/${m.id}`);
  await page.getByRole("button", { name: "Dela", exact: true }).click();
  const share = page.getByRole("dialog", { name: "Läsbar länk till protokollet" });
  await expect(share).toContainText("Alla med länken kan läsa protokollet. Inte transkriptionen.");
  await share.getByRole("button", { name: "Dela läsbar länk" }).click();
  const field = share.getByRole("textbox", { name: "Läsbar länk till protokollet" });
  await expect(field).toHaveValue(/\/p\/[A-Za-z0-9_-]{43}$/);
  const url = await field.inputValue();
  const path = new URL(url).pathname;
  await expectAccessible(page);
  expect(formatOffenders("share popover", await auditBorders(page)), "double borders (box in a box, or lines that touch)").toEqual([]);
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(field).toBeVisible();
  await expectAccessible(page);
  await page.emulateMedia({ colorScheme: "light" });

  // 2. Signed out: the protocol, and only the protocol.
  const stranger = await strangerPage(browser, blocked, page);
  const res = await stranger.goto(path);
  expect(res?.status()).toBe(200);
  expect(res?.headers()["referrer-policy"]).toBe("no-referrer");
  expect(res?.headers()["x-robots-tag"]).toContain("noindex");
  expect(res?.headers()["cache-control"]).toContain("no-store");
  await expect(stranger.getByRole("heading", { level: 1, name: "Styrelsemöte april" })).toBeVisible();
  await expect(stranger.getByText("Närvarande: Anna Berg, Erik Lund")).toBeVisible();
  await expect(stranger.getByRole("listitem").filter({ hasText: "Vårfesten blir 12 april" })).toHaveCount(1);
  await expect(stranger.getByRole("listitem").filter({ hasText: "Boka festlokalen" })).toHaveCount(1);
  // No edit controls, no transcript jumps.
  await expect(stranger.getByRole("button", { name: /Ändra|Lägg till|Klar:|Visa var det sades/ })).toHaveCount(0);
  await expect(stranger.getByRole("checkbox")).toHaveCount(0);
  // The whole response (HTML and the serialized props): none of the rest, and no ids or addresses.
  const html = await res!.text();
  for (const secret of [GIST, SAID, "Sammanfattningens egen rubrik", "Vem håller i musiken?", "Lokalen diskuterades länge.", "procent av taltiden", org.id, m.id, adminId, ...personIds, "@e2e.test", org.name]) {
    expect(html, `the shared page leaks "${secret}"`).not.toContain(secret);
  }
  await expectAccessible(stranger);
  expect(formatOffenders("shared protocol", await auditBorders(stranger)), "double borders (box in a box, or lines that touch)").toEqual([]);
  await stranger.emulateMedia({ colorScheme: "dark" });
  await expect(stranger.getByRole("heading", { level: 1, name: "Styrelsemöte april" })).toBeVisible();
  await expectAccessible(stranger);
  await stranger.emulateMedia({ colorScheme: "light" });

  // 3. Sluta dela.
  await share.getByRole("button", { name: "Sluta dela" }).click();
  await expect(share.getByRole("status")).toHaveText("Länken fungerar inte längre.");
  await expect(share.getByRole("button", { name: "Dela läsbar länk" })).toBeVisible();

  // 4. The same link no longer works: a quiet 404.
  await expectGone(stranger, path);

  // A new link after that is a different one; the old stays dead.
  await share.getByRole("button", { name: "Dela läsbar länk" }).click();
  await expect(field).toHaveValue(/\/p\/[A-Za-z0-9_-]{43}$/);
  const again = await field.inputValue();
  expect(again).not.toBe(url);
  expect((await stranger.goto(new URL(again).pathname))?.status()).toBe(200);
  await expectGone(stranger, path);
  await expect(stranger.getByText("Vårfesten blir 12 april")).toHaveCount(0);
  await expectAccessible(stranger);
  await stranger.context().close();
});

/** The quiet 404: a real status, the link's headers, one message. */
async function expectGone(page: Page, path: string) {
  const res = await page.goto(path);
  expect(res?.status()).toBe(404);
  expect(res?.headers()["referrer-policy"]).toBe("no-referrer");
  expect(res?.headers()["x-robots-tag"]).toContain("noindex");
  expect(res?.headers()["cache-control"]).toContain("no-store");
  await expect(page.getByRole("heading", { level: 1, name: "Länken fungerar inte längre" })).toBeVisible();
}

// No database touched (the shape is checked first): runs with E2E_NO_DB=1 too.
test("a malformed link is a quiet 404", async ({ page }) => {
  await expectGone(page, "/p/inte-en-lank");
  await expectAccessible(page);
});

test("an unknown link of the right shape is the same quiet 404", async ({ page }) => {
  await expectGone(page, `/p/${"A".repeat(43)}`);
});
