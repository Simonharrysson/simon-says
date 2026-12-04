import { auditBorders, formatOffenders } from "../border-audit";
import { expect, expectAccessible, seedMeeting, test } from "../fixtures";

// The structured summary (0085) at the top of a finished meeting's page, from a stored fixture
// (no Claude call): the gist, Diskussion, Öppna frågor and Taltid (behind a click), above Beslut. All of it is drawn
// from what was said: only while the förening shares its transcript (transcript_visible, 0069);
// otherwise no panel at all. Light and dark, desktop and phone. Fictional data.

const SUMMARY = {
  v: 1,
  locale: "sv",
  title: "Styrelsemöte – budget och hackathon",
  gist: "Styrelsen antog budgeten och bestämde datum för hackathonet.",
  topics: [
    { name: "Budget 2027", minutes: 14, bullets: ["Intäkterna beräknas till 42 000 kr.", "En buffert på 5 000 kr föreslogs."] },
    { name: "Hackathon", minutes: null, bullets: ["Datum 14–15 mars."] },
  ],
  decisions: ["Budgeten antogs."],
  tasks: [{ owner: "Anna Berg", text: "Boka lokalen", due: "fredag" }],
  openQuestions: ["Vem betalar maten under hackathonet?"],
  talk: [
    { name: "Anna Berg", pct: 62 },
    { name: "Erik Lund", pct: 38 },
  ],
  durationSeconds: 2520,
  generatedAt: "2026-11-24T18:00:00.000Z",
};

test("the meeting page shows the summary above Beslut; without the transcript no summary at all @phone", async ({ page, db, seedOrg }) => {
  const org = await seedOrg();
  const m = await seedMeeting(db, org, { items: [{ section: "decision", text: "Budgeten antogs med buffert" }] });
  // Server-only table (0085): seeded with the service role.
  const set = await db.from("meeting_ai_summaries").insert({ meeting_id: m.id, summary: SUMMARY });
  if (set.error) throw new Error(set.error.message);

  await page.goto(`/orgs/${org.id}/mote/${m.id}`);
  const panel = page.getByRole("region", { name: "Sammanfattning" });
  await expect(panel).toBeVisible();
  await expect(panel).toContainText(SUMMARY.gist);
  const discussion = panel.getByRole("region", { name: "Diskussion" });
  // A topic is its name alone: no "· 14 min" (time figures are rarely needed).
  await expect(discussion).toContainText("Budget 2027");
  await expect(discussion).not.toContainText("14 min");
  await expect(discussion).toContainText("En buffert på 5 000 kr föreslogs.");
  await expect(panel.getByRole("region", { name: "Öppna frågor" })).toContainText(SUMMARY.openQuestions[0]);
  // Taltid is closed by default: one click opens it, and it stays open on the next visit.
  const talk = panel.getByRole("button", { name: "Taltid" });
  await expect(talk).toHaveAttribute("aria-expanded", "false");
  await expect(panel.getByRole("listitem", { name: "Anna Berg: 62 procent av taltiden" })).toBeHidden();
  // A click that lands before the page has hydrated opens nothing (client-only): again, while closed.
  await expect(async () => {
    if ((await talk.getAttribute("aria-expanded")) !== "true") await talk.click({ timeout: 2000 });
    await expect(talk).toHaveAttribute("aria-expanded", "true", { timeout: 2000 });
  }).toPass({ timeout: 30_000 });
  await expect(panel.getByRole("listitem", { name: "Anna Berg: 62 procent av taltiden" })).toBeVisible();
  await page.reload();
  await expect(panel.getByRole("button", { name: "Taltid" })).toHaveAttribute("aria-expanded", "true");
  await expect(panel.getByRole("listitem", { name: "Anna Berg: 62 procent av taltiden" })).toBeVisible();
  // Above the notes' decisions.
  const [summaryBox, decisionsBox] = await Promise.all([panel.boundingBox(), page.getByRole("heading", { name: "Protokoll", exact: true }).boundingBox()]);
  expect(summaryBox!.y).toBeLessThan(decisionsBox!.y);
  await expectAccessible(page);
  expect(formatOffenders("meeting summary", await auditBorders(page)), "double borders (box in a box, or lines that touch)").toEqual([]);

  await page.emulateMedia({ colorScheme: "dark" });
  await expect(panel).toBeVisible();
  await expectAccessible(page);
  await page.emulateMedia({ colorScheme: "light" });

  // The förening stops sharing its transcript: no summary at all; the notes' decisions stay.
  const off = await db.from("orgs").update({ share_transcript: false }).eq("id", org.id);
  if (off.error) throw new Error(off.error.message);
  await page.reload();
  await expect(page.getByText("Budgeten antogs med buffert")).toBeVisible();
  await expect(panel).toHaveCount(0);
  for (const part of [SUMMARY.gist, SUMMARY.openQuestions[0], "Budget 2027"]) await expect(page.getByText(part)).toHaveCount(0);
});
