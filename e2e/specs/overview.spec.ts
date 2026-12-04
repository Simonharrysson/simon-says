import { expect, expectAccessible, fake, seedMeeting, test } from "../fixtures";

const must = <T>(what: string, r: { data: T; error: { message: string } | null }): T => {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r.data;
};
// Old protocols come in as files since PR D (no Drive import); that path is no-drive.spec.ts's "old protocols uploaded as files".

// Översikt: goals are made by people (0095): an admin writes, marks done and keeps them; a goal
// someone named in a meeting is only a suggestion until the admin adds it. The protocol import's
// small path (read access → folder → Docs → read directly).

test("Översikt: Lägg till mål → Spara → Klar; nothing proposed by Simon Says @phone", async ({ page, seedOrg, db }) => {
  const org = await seedOrg({ people: ["Anna Berg"] });
  for (const daysAgo of [21, 14, 7]) {
    await seedMeeting(db, org, { daysAgo, items: [{ section: "decision", text: `Hackathon-beslut ${daysAgo}` }, { section: "action", text: "Boka lokal", owner: "Anna Berg" }] });
  }
  await page.goto(`${org.url}?flik=oversikt`);
  await expect(page.getByRole("link", { name: "Översikt" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { name: "Mål" })).toBeVisible();
  await expect(page.getByText("Inga mål än")).toBeVisible();
  // No AI proposal any more.
  await expect(page.getByRole("button", { name: "Föreslå mål" })).toHaveCount(0);
  await expectAccessible(page);

  await page.getByRole("button", { name: "Lägg till mål" }).click();
  await page.getByLabel("Mål 1", { exact: true }).fill("Ett hackathon den 14 februari");
  await page.getByLabel("Varför, mål 1").fill("Fler nya medlemmar");
  await page.getByRole("button", { name: "Spara målen" }).click();

  const goals = page.getByRole("list", { name: "Mål", exact: true });
  await expect(goals).toContainText("Ett hackathon den 14 februari");
  await expectAccessible(page);

  // Done: a person's tick, kept after a reload.
  await page.getByRole("checkbox", { name: "Klar: Ett hackathon den 14 februari" }).check();
  await expect(goals).toContainText(/Klar/);
  await page.reload();
  await expect(page.getByRole("checkbox", { name: "Klar: Ett hackathon den 14 februari" })).toBeChecked();
});

test("Översikt: a goal named in a meeting is a suggestion: Lägg till adds it, Inte nu hides it", async ({ page, seedOrg, db }) => {
  const org = await seedOrg({ people: ["Anna Berg"] });
  const meeting = await seedMeeting(db, org, { daysAgo: 2 });
  // What the summary step stores when someone said "vårt mål är …" (service role only).
  must("suggest", await db.rpc("add_goal_suggestions", { p_meeting_id: meeting.id, p_goals: [{ title: "Sextio medlemmar till mars", quote: "Vårt mål är sextio medlemmar till mars." }, { title: "Egen lokal", quote: "Det här är ett mål: en egen lokal." }] }));
  await page.goto(`${org.url}?flik=oversikt`);
  const suggestions = page.getByRole("list", { name: "Förslag på mål" });
  await expect(suggestions.getByRole("listitem")).toHaveCount(2);
  await expect(suggestions).toContainText("Förslag: Sextio medlemmar till mars");
  // What was said, and who will see the goal.
  await expect(suggestions).toContainText("Vårt mål är sextio medlemmar till mars.");
  await expect(suggestions.getByText("Alla i organisationen ser målet").first()).toBeVisible();
  // Nothing is added without a click.
  await expect(page.getByText("Inga mål än")).toBeVisible();
  await expectAccessible(page);

  const first = suggestions.getByRole("listitem").filter({ hasText: "Sextio medlemmar till mars" });
  await first.getByRole("button", { name: "Lägg till" }).click();
  await expect(page.getByRole("list", { name: "Mål", exact: true })).toContainText("Sextio medlemmar till mars");
  await expect(page.getByRole("list", { name: "Mål", exact: true })).toContainText("Från ett möte");

  const second = suggestions.getByRole("listitem").filter({ hasText: "Egen lokal" });
  await second.getByRole("button", { name: "Inte nu" }).click();
  await expect(page.getByRole("list", { name: "Förslag på mål" })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("list", { name: "Förslag på mål" })).toHaveCount(0);
  await expect(page.getByRole("list", { name: "Mål", exact: true })).not.toContainText("Egen lokal");
});
