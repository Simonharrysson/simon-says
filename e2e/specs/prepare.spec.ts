import { ADMIN_EMAIL } from "../env";
import { ensureUser, expect, expectAccessible, fake, seedMeeting, test } from "../fixtures";

// Förbered möte: the draft carries last week's open task, a point typed in the field but never
// added with "Lägg till" still lands on the agenda, and the agenda Doc is written.

test("Förbered möte: Från förra veckan and a typed-but-not-added point reach the Doc @phone", async ({ page, seedOrg, db }) => {
  const org = await seedOrg({ people: ["Anna Berg"] });
  await seedMeeting(db, org, { daysAgo: 7, items: [{ section: "action", text: "Boka lokal till hackathonet", owner: "Anna Berg" }, { section: "decision", text: "Vi kör hackathon" }] });

  await page.goto(`${org.url}/forbered`);
  await expect(page.getByRole("group", { name: "Vilket möte?" })).toBeVisible();
  await expectAccessible(page);
  await page.getByRole("button", { name: "Ta fram dagordningen" }).click();

  // The draft: Från förra veckan holds the open task (and not the decision).
  const agenda = page.getByRole("list", { name: "Dagordning" });
  await expect(agenda).toBeVisible();
  await expect(page.getByText("Boka lokal till hackathonet")).toBeVisible();
  await expect(page.getByText("Vi kör hackathon")).toHaveCount(0);
  await expectAccessible(page);

  // Typed, never added.
  await page.getByLabel("Lägg till punkt").fill("Rekrytering");
  await page.getByRole("button", { name: "Skapa dagordning" }).click();
  await expect(page.getByText("Dokumentet är skapat")).toBeVisible();

  const [doc] = await fake.files(`Dagordning – ${org.name}`);
  expect(doc, "the agenda Doc in Drive").toBeTruthy();
  const text = await fake.docText(doc.id);
  expect(text).toContain("Rekrytering");
  expect(text).toContain("Boka lokal till hackathonet");
  expect(text).toContain("Från förra veckan");

  // Simon's "Rekrytering" bug: the typed point stays on the agenda when it is opened again.
  await page.getByRole("link", { name: `Till ${org.name}` }).click();
  await expect(page.getByText("Nästa möte")).toBeVisible();
  await page.getByRole("link", { name: "Ändra", exact: true }).click();
  // A click before hydration submits the form natively (the page reloads): click until it takes.
  // Only while the button is still there: a slow first click that did take removes it, and a
  // second click would then wait for a button that never comes back.
  const editing = page.getByText("Du ändrar en förberedd dagordning");
  await expect(async () => {
    const takeOut = page.getByRole("button", { name: "Ta fram dagordningen" });
    if (!(await editing.isVisible()) && (await takeOut.isVisible())) await takeOut.click({ timeout: 2000 });
    await expect(editing).toBeVisible({ timeout: 5000 });
  }).toPass({ timeout: 40_000 });
  const labels = await page.getByRole("list", { name: "Dagordning" }).getByRole("textbox").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
  expect(labels).toContain("Rekrytering");
  expect(await fake.docText(doc.id)).toContain("Rekrytering");
});

// "Vem ska se det här?" (0082): the agenda Doc and prepared_agendas are shared with every member,
// so the preparer's own "Bara jag" import and the goals made from it never reach them.
test("Förbered möte: a Bara jag import and its goals stay out of the shared agenda", async ({ page, seedOrg, db }) => {
  const org = await seedOrg({ people: ["Anna Berg"] });
  await seedMeeting(db, org, { daysAgo: 7, items: [{ section: "action", text: "Boka lokal till hackathonet", owner: "Anna Berg" }] });
  const adminId = await ensureUser(db, ADMIN_EMAIL);
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const saved = await db.rpc("save_history_protocol_as", {
    p_org_id: org.id,
    p_imported_by: adminId,
    p_drive_file_id: "doc-secret-me-0001",
    p_section: 0,
    p_sections: 1,
    p_meeting_date: yesterday,
    p_date_from: "doc",
    p_items: [{ kind: "task", text: "Hemlig uppgift från Bara jag", owner: "Ordförande", done: false }],
    p_audience: "me",
  });
  expect(saved.error).toBeNull();
  expect((await db.from("org_goals").insert({ org_id: org.id, tier: `user:${adminId}`, position: 0, title: "Hemligt mål från Bara jag" })).error).toBeNull();

  await page.goto(`${org.url}/forbered`);
  await page.getByRole("button", { name: "Ta fram dagordningen" }).click();
  await expect(page.getByRole("list", { name: "Dagordning" })).toBeVisible();
  await expect(page.getByText("Boka lokal till hackathonet")).toBeVisible();
  await expect(page.getByText(/Hemlig uppgift|Hemligt mål/)).toHaveCount(0);
  await page.getByRole("button", { name: "Skapa dagordning" }).click();
  await expect(page.getByText("Dokumentet är skapat")).toBeVisible();

  const [doc] = await fake.files(`Dagordning – ${org.name}`);
  const text = await fake.docText(doc.id);
  expect(text).toContain("Boka lokal till hackathonet");
  expect(text).not.toMatch(/Hemlig uppgift|Hemligt mål/);
  // What every member reads of the prepared agenda (its stored items, lines and carried tasks).
  const { data: rows } = await db.from("prepared_agendas").select("*").eq("org_id", org.id);
  expect(rows).toHaveLength(1);
  expect(JSON.stringify(rows)).not.toMatch(/Hemlig uppgift|Hemligt mål/);
});
