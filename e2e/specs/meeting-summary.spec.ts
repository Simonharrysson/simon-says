import { auditBorders, formatOffenders } from "../border-audit";
import { expect, expectAccessible, seedMeeting, test } from "../fixtures";

// The structured summary (0086) at the top of a finished meeting's page, from a stored fixture
// (no Claude call): the gist, Diskussion, Öppna frågor and Taltid, above Beslut. What was said
// (gist, Diskussion, Taltid) only while the förening shares its transcript (transcript_visible,
// 0069); otherwise the open questions alone. Light and dark, desktop and phone. Fictional data.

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

test("the meeting page shows the summary above Beslut; without the transcript only the open questions @phone", async ({ page, db, seedOrg }) => {
  const org = await seedOrg();
  const m = await seedMeeting(db, org, { items: [{ section: "decision", text: "Budgeten antogs med buffert" }] });
  const set = await db.from("meetings").update({ ai_summary: SUMMARY, summary_state: "sent" }).eq("id", m.id);
  if (set.error) throw new Error(set.error.message);

  await page.goto(`/orgs/${org.id}/mote/${m.id}`);
  const panel = page.getByRole("region", { name: "Sammanfattning" });
  await expect(panel).toBeVisible();
  await expect(panel).toContainText(SUMMARY.gist);
  const discussion = panel.getByRole("region", { name: "Diskussion" });
  await expect(discussion).toContainText("Budget 2027 · 14 min");
  await expect(discussion).toContainText("En buffert på 5 000 kr föreslogs.");
  await expect(panel.getByRole("region", { name: "Öppna frågor" })).toContainText(SUMMARY.openQuestions[0]);
  await expect(panel.getByRole("listitem", { name: "Anna Berg: 62 procent av taltiden" })).toBeVisible();
  // Above the notes' decisions.
  const [summaryBox, decisionsBox] = await Promise.all([panel.boundingBox(), page.getByRole("heading", { name: "Beslut" }).boundingBox()]);
  expect(summaryBox!.y).toBeLessThan(decisionsBox!.y);
  await expectAccessible(page);
  expect(formatOffenders("meeting summary", await auditBorders(page)), "double borders (box in a box, or lines that touch)").toEqual([]);

  await page.emulateMedia({ colorScheme: "dark" });
  await expect(panel).toBeVisible();
  await expectAccessible(page);
  await page.emulateMedia({ colorScheme: "light" });

  // The förening stops sharing its transcript: what was said is gone, the open questions stay.
  const off = await db.from("orgs").update({ share_transcript: false }).eq("id", org.id);
  if (off.error) throw new Error(off.error.message);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Beslut" })).toBeVisible();
  await expect(panel).toBeVisible();
  await expect(panel).toContainText(SUMMARY.openQuestions[0]);
  await expect(panel).not.toContainText(SUMMARY.gist);
  await expect(panel.getByRole("region", { name: "Diskussion" })).toHaveCount(0);
  await expect(panel.getByText("Taltid")).toHaveCount(0);
});
