import { expect, expectAccessible, fake, seedMeeting, test } from "../fixtures";

const must = <T>(what: string, r: { data: T; error: { message: string } | null }): T => {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r.data;
};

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
  await expect(suggestions.getByText("Alla i föreningen ser målet").first()).toBeVisible();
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

test("protocol import, small path: read access → folder → Docs → read", async ({ seedOrg, newEmail, signedIn }) => {
  // Its own admin: the read access it grants (24 h) must not leak into a retry or another spec
  // (a retry as the shared admin would never see "Ge åtkomst" again).
  const admin = newEmail("import-admin");
  const org = await seedOrg({ admin });
  const folder = await fake.createDoc({ name: `Protokoll ${org.name}`, mimeType: "application/vnd.google-apps.folder", owner: admin });
  for (const date of ["2025-09-02", "2025-09-16", "2025-10-07"]) {
    await fake.createDoc({
      name: `${date} Styrelsemöte`,
      parents: [folder.id],
      owner: admin,
      createdTime: `${date}T18:00:00Z`,
      modifiedTime: `${date}T20:00:00Z`,
      paragraphs: [
        { text: `Styrelsemöte ${date}`, style: "HEADING_1" },
        { text: "Närvarande: Anna Berg, Erik Lund" },
        { text: "Beslut: hackathonet planeras till februari." },
        { text: "Att göra: Anna bokar lokal." },
      ],
    });
  }

  // The sign-in's `next` takes no query string: open the tab after it.
  const { page } = await signedIn(admin, org.url);
  await page.goto(`${org.url}?flik=oversikt`);
  await page.getByRole("button", { name: "Läs in gamla protokoll" }).click();
  await page.getByRole("button", { name: "Ge åtkomst" }).click();

  // Back from Google's consent with read access: step 1, the folders.
  await expect(page.getByText("Steg 1 av 2: Välj mapparna med protokollen")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("checkbox", { name: `Välj ${folder.name}` }).check();
  await page.getByRole("button", { name: "Visa mötena i 1 mapp" }).click();

  await expect(page.getByText("Steg 2 av 2: Välj protokollen")).toBeVisible();
  const docs = page.getByRole("list", { name: "Dokument" });
  await expect(docs.getByRole("listitem")).toHaveCount(3);
  await page.getByLabel(/Välj alla som inte är inlästa/).check();
  await page.getByRole("button", { name: "Fortsätt med 3 protokoll" }).click();

  await expect(page.getByText("3 möten att läsa in")).toBeVisible();
  await page.getByRole("button", { name: "Läs in 3 protokoll" }).click();

  // Read directly (small import). No goals proposal follows (goals are made by people, 0095).
  await expect(page.getByRole("status").filter({ hasText: "3 protokoll inlästa" })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole("list", { name: "Protokoll" }).getByRole("listitem")).toHaveCount(3);
  await page.getByRole("button", { name: "Klar", exact: true }).click();
  expect(await fake.claudeCalls("extract")).not.toHaveLength(0);
  await expect(page.getByText(/3 inlästa gamla protokoll/)).toBeVisible();
  await expect(page.getByLabel("Mål 1", { exact: true })).toHaveCount(0);
});
