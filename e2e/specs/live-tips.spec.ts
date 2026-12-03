import { SCRIPTED } from "../fakes/scripted";
import { ADMIN_EMAIL } from "../env";
import { expect, expectAccessible, fake, test } from "../fixtures";

// The live page, conclusions first (2026-12-01): who said what is a slim strip with the last lines,
// "Hela texten" opens the whole transcript (a side sheet; a bottom sheet on a phone),
// and "Tips från Claude" shows the person who started the meeting 0–2 private pointers (the fake
// Claude answers; no paid call). Only on their screen: never in the document, never for another member.

test("the transcript strip and its sheet; Tips från Claude: private, dismissable, switchable @phone", async ({ page: memberPage, seedOrg, signedIn, newEmail, db }) => {
  test.setTimeout(90_000);
  const email = newEmail("ordf");
  // The shared admin is a plain member here: the one who must never see the tips.
  const org = await seedOrg({ admin: email, members: [ADMIN_EMAIL] });
  const { page } = await signedIn(email, org.url);
  // Ask for tips every few seconds instead of every 2.5 minutes (honoured outside production only).
  await page.addInitScript(() => {
    (window as unknown as { __tipsEveryMs: number }).__tipsEveryMs = 4000;
  });

  await page.goto(org.url);
  await page.getByRole("link", { name: /^Starta mötet?$/ }).first().click();
  const consent = page.getByRole("checkbox", { name: "Alla i rummet vet att mötet spelas in och transkriberas, att ljudet sparas i upp till 90 dagar och att de kan be om paus" });
  await expect(async () => {
    await consent.check({ timeout: 2000 });
  }).toPass({ timeout: 30_000 });
  await page.getByRole("button", { name: "Starta mötet" }).click();
  await expect(page.getByRole("heading", { name: "Namnrunda" })).toBeVisible({ timeout: 30_000 });
  const meetingId = page.url().split("/").at(-1)!;
  await page.getByRole("button", { name: "Hoppa över" }).click();

  // 3. The notes come first; the transcript is a slim strip under them, the whole text a tap away.
  const turns = page.getByRole("log", { name: "Det som sagts" });
  const strip = page.getByTestId("transcript-strip");
  const notesBox = await page.getByRole("region", { name: "Anteckningar", exact: true }).boundingBox();
  const stripBox = await strip.boundingBox();
  expect(stripBox!.y).toBeGreaterThan(notesBox!.y);
  await expect(turns).toHaveCount(0);
  await expect(strip).toContainText(/Talare \d/, { timeout: 30_000 });
  // The strip holds its height whatever is said (no layout shift).
  const h1 = (await strip.boundingBox())!.height;
  await page.waitForTimeout(2500);
  expect((await strip.boundingBox())!.height).toBe(h1);
  // Naming voices stays right there in the speaker list.
  await expect(page.getByRole("region", { name: "Talare", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Hela texten" }).click();
  const sheet = page.getByRole("dialog", { name: "Hela texten" });
  await expect(sheet).toBeVisible();
  await expect(turns.getByRole("listitem").first()).toBeVisible({ timeout: 30_000 });
  await expect(turns).toContainText(/Talare \d/);
  await expectAccessible(page);
  // Esc closes it; focus goes back to "Hela texten".
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(turns).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Hela texten" })).toBeFocused();

  // 4. Tips from the (fake) Claude, on for the starter: one line each, the long one cut to 120.
  const tips = page.getByRole("region", { name: "Tips", exact: true });
  await expect(tips.getByRole("switch", { name: "Tips från Claude" })).toBeChecked();
  await expect(tips.getByRole("listitem").filter({ hasText: SCRIPTED.tips[0] })).toBeVisible({ timeout: 45_000 });
  const second = tips.getByRole("listitem").filter({ hasText: SCRIPTED.tips[1].slice(0, 40) });
  await expect(second).toBeVisible();
  const shown = (await second.textContent()) ?? "";
  expect(shown).toContain("…");
  expect(shown).not.toContain(SCRIPTED.tips[1]);
  await expectAccessible(page);

  // One tap dismisses a tip.
  await tips.getByRole("listitem").filter({ hasText: SCRIPTED.tips[0] }).getByRole("button", { name: "Dölj tipset" }).click();
  await expect(tips.getByRole("listitem").filter({ hasText: SCRIPTED.tips[0] })).toHaveCount(0);

  // Private: another member of the förening gets no tips, and they never reach the Doc.
  const res = await memberPage.request.post(`/api/meetings/${meetingId}/tips`, { data: {} });
  expect(res.status()).toBe(403);
  // The meeting's document (PR D: its rows, no Google Doc) never holds a tip.
  const { data: rows } = await db.from("note_items").select("text").eq("meeting_id", meetingId);
  expect(JSON.stringify(rows ?? [])).not.toContain(SCRIPTED.tips[0]);
  expect(await fake.files(org.name)).toHaveLength(0);
  // Only a count is kept, never the tips' text.
  const { data: events } = await db.from("meeting_events").select("detail").eq("meeting_id", meetingId).eq("kind", "tip");
  expect(events!.length).toBeGreaterThanOrEqual(1);
  expect(JSON.stringify(events)).not.toContain(SCRIPTED.tips[0].slice(0, 20));

  // The switch turns them off, remembered.
  await tips.getByRole("switch", { name: "Tips från Claude" }).click();
  await expect(tips.getByRole("listitem")).toHaveCount(0);
  expect(await page.evaluate(() => window.localStorage.getItem("simon-says.live.tips"))).toBe("0");
});
