import { SCRIPTED } from "../fakes/scripted";
import { expect, expectAccessible, fake, seedMeeting, test } from "../fixtures";

// Översikt: goals proposed by (scripted) Claude and approved. Old protocols come in as files since
// PR D (no Drive import: "Läs in gamla protokoll" opens the upload for every org); that path, files
// → goals over the whole history, is no-drive.spec.ts's "old protocols uploaded as files".

test("Översikt: Föreslå mål → edit → Godkänn målen @phone", async ({ page, seedOrg, db }) => {
  const org = await seedOrg({ people: ["Anna Berg"] });
  for (const daysAgo of [21, 14, 7]) {
    await seedMeeting(db, org, { daysAgo, items: [{ section: "decision", text: `Hackathon-beslut ${daysAgo}` }, { section: "action", text: "Boka lokal", owner: "Anna Berg" }] });
  }
  await page.goto(`${org.url}?flik=oversikt`);
  await expect(page.getByRole("link", { name: "Översikt" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { name: "Mål" })).toBeVisible();
  await expectAccessible(page);

  await page.getByRole("button", { name: "Föreslå mål" }).click();
  await expect(page.getByLabel("Mål 1", { exact: true })).toHaveValue(SCRIPTED.goals[0].title);
  await expect(page.getByLabel("Mål 2", { exact: true })).toHaveValue(SCRIPTED.goals[1].title);
  expect(await fake.claudeCalls("goals")).not.toHaveLength(0);
  await expectAccessible(page);

  // The admin edits before approving.
  await page.getByLabel("Mål 2", { exact: true }).fill("Ett hackathon den 14 februari");
  await page.getByRole("button", { name: "Godkänn målen" }).click();

  const goals = page.getByRole("list", { name: "Mål" });
  await expect(goals).toContainText(SCRIPTED.goals[0].title);
  await expect(goals).toContainText("Ett hackathon den 14 februari");
  await page.reload();
  await expect(page.getByRole("list", { name: "Mål" })).toContainText("Ett hackathon den 14 februari");
});
