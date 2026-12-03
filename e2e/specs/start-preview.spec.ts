import type { Locator, Page } from "@playwright/test";
import { ensureUser, expect, expectAccessible, fake, seedMeeting, test, type Fixtures, type SeededOrg } from "../fixtures";

// The Nästa möte card shows the page "Starta mötet" will create, before it is created, for each
// template (Standard, the förening's own format). The check that it can't lie: every line the
// preview shows is in the Doc the start then made.

const CONSENT = "Alla i rummet vet att mötet spelas in och transkriberas, att ljudet sparas i upp till 90 dagar och att de kan be om paus";

async function expectNoOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, "horizontal overflow in px").toBeLessThanOrEqual(0);
}

// lib/formats/standard.ts's Veckomöte, as data: that module loads the i18n JSON, which the
// Playwright runner can't import. The test compares the card with the Doc, never with this.
const VECKOMOTE = {
  kind: "veckomote",
  title: "Mötesprotokoll",
  infoTable: ["Datum", "Tid", "Närvarande", "Sekreterare"],
  agendaHeading: "Agenda",
  fixedAgendaItems: [
    { key: "approve", label: "Godkänn dagordning", role: "procedural" },
    { key: "followup", label: "Från förra veckan", role: "followup" },
    { key: "other", label: "Övrigt", role: "other", position: "last" },
  ],
  numbering: "numbered",
  tasksSection: { label: "Vad ska vi göra till nästa gång?", groupBy: "role" },
  notesSection: { label: "Anteckningar" },
  decisionPrefix: "Beslut:",
  taskStyle: "role-first",
  tone: "full-sentences",
  signatures: null,
  requiredItems: [],
};

/** A förening whose default format is Veckomöte (seeded as the admin's choice would store it). */
async function veckomoteOrg(seedOrg: Fixtures["seedOrg"], db: Fixtures["db"], admin: string): Promise<SeededOrg> {
  const org = await seedOrg({ admin });
  const { error } = await db.from("format_profiles").insert({ org_id: org.id, kind: "veckomote", profile: VECKOMOTE, is_default: true });
  if (error) throw new Error(`seed format: ${error.message}`);
  return org;
}

/** The preview's written lines (title, headings, agenda items), in order. */
async function previewLines(page: Page, state = "unprepared"): Promise<string[]> {
  const lines = await page.locator(`section[data-hero="${state}"] figure [data-line]`).allInnerTexts();
  return lines.map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
}

/** Start from the card through the consent step; the new Doc's id (never one of `except`). */
async function startFromCard(page: Page, org: SeededOrg, opts: { state?: string; except?: string[] } = {}): Promise<string> {
  await page.locator(`section[data-hero="${opts.state ?? "unprepared"}"]`).getByRole("link", { name: "Starta mötet" }).click();
  await expect(page.getByRole("heading", { name: "Innan ni börjar" })).toBeVisible();
  const consent = page.getByRole("checkbox", { name: CONSENT });
  await expect(async () => {
    await consent.check({ timeout: 2000 });
  }).toPass({ timeout: 30_000 });
  await page.getByRole("button", { name: "Starta mötet" }).click();
  await expect(page).toHaveURL(/\/meetings\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  const fresh = async () => (await fake.files(`Mötesprotokoll – ${org.name}`)).filter((f) => !opts.except?.includes(f.id));
  await expect.poll(async () => (await fresh()).length, { timeout: 30_000 }).toBeGreaterThan(0);
  const [doc] = await fresh();
  return doc.id;
}

/** Press a picker button until it sticks (a click before hydration does nothing). */
async function pick(button: Locator) {
  await expect(async () => {
    await button.click({ timeout: 2000 });
    await expect(button).toHaveAttribute("aria-pressed", "true", { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
}

test("Nästa möte: the förening's format is preselected, its page is the Doc the start creates @phone", async ({ seedOrg, signedIn, newEmail, db }) => {
  const admin = newEmail("ordf");
  const org = await veckomoteOrg(seedOrg, db, admin);
  const { page } = await signedIn(admin, org.url);

  const card = page.locator('section[data-hero="unprepared"]');
  const picker = card.getByRole("group", { name: "Mall" });
  await expect(picker.getByRole("button", { name: "Veckomöte" })).toHaveAttribute("aria-pressed", "true");
  await expect(picker.getByRole("button", { name: "Standard" })).toHaveAttribute("aria-pressed", "false");
  const preview = card.getByRole("figure", { name: "Så blir dokumentet: Veckomöte" });
  await expect(preview).toContainText("Mötesprotokoll");
  await expect(preview).toContainText("Godkänn dagordning");
  // One primary action; Förbered stays, quietly.
  await expect(card.getByRole("link", { name: "Starta mötet" })).toHaveAttribute("href", /\?mall=f-[0-9a-f-]{36}$/);
  await expect(card.getByRole("link", { name: "Förbered nästa möte" })).toBeVisible();
  await expect(card).not.toContainText("Ingen dagordning");
  await expectNoOverflow(page);
  await expectAccessible(page);

  const shown = await previewLines(page);
  const docId = await startFromCard(page, org);
  await expect.poll(() => fake.docText(docId), { timeout: 30_000 }).toContain("Godkänn dagordning");
  const text = await fake.docText(docId);
  expect(shown.length).toBeGreaterThan(4);
  for (const line of shown) expect(text, `preview line "${line}" in the Doc`).toContain(line);
});

test("Nästa möte: picking Standard shows the topic-led page (date, who was there, topics, Att göra), and the start makes that Doc", async ({ seedOrg, signedIn, newEmail, db }) => {
  const admin = newEmail("ordf");
  const org = await veckomoteOrg(seedOrg, db, admin);
  const { page } = await signedIn(admin, org.url);

  const card = page.locator('section[data-hero="unprepared"]');
  const standard = card.getByRole("group", { name: "Mall" }).getByRole("button", { name: "Standard" });
  // Retried until it sticks: a click before hydration does nothing.
  await expect(async () => {
    await standard.click({ timeout: 2000 });
    await expect(standard).toHaveAttribute("aria-pressed", "true", { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  const preview = card.getByRole("figure", { name: "Så blir dokumentet: Standard" });
  for (const label of ["Datum", "Närvarande", "Att göra"]) await expect(preview).toContainText(label);
  // No fixed v1 sections: the topics are written as the meeting goes.
  for (const gone of ["Beslut", "Diskuterat", "Pågår nu", "Godkänn dagordning"]) await expect(preview).not.toContainText(gone);
  await expect(card.getByRole("link", { name: "Starta mötet" })).toHaveAttribute("href", `/meetings/ny/${org.id}?mall=k-enkel`);

  const shown = await previewLines(page);
  const docId = await startFromCard(page, org);
  await expect.poll(() => fake.docText(docId), { timeout: 30_000 }).toContain("LIVE");
  const text = await fake.docText(docId);
  // The preview's one text line is "Att göra", shown because its talking points hold a task: the Doc
  // writes that heading with the first task (no empty fixed section), so a new Doc has no heading yet.
  expect(shown).toEqual(["Att göra"]);
  expect(text).not.toContain("Att göra");
  for (const gone of ["Beslut", "Diskuterat", "Pågår nu", "Godkänn dagordning"]) expect(text).not.toContain(gone);
});

test("Nästa möte: picking Tom starts a near-blank Doc in that format, and Tom is preselected next time", async ({ seedOrg, signedIn, newEmail, db }) => {
  const admin = newEmail("ordf");
  const org = await veckomoteOrg(seedOrg, db, admin);
  const { page } = await signedIn(admin, org.url);

  const card = page.locator('section[data-hero="unprepared"]');
  const picker = card.getByRole("group", { name: "Mall" });
  const tom = picker.getByRole("button", { name: "Tom" });
  await expect(async () => {
    await tom.click({ timeout: 2000 });
    await expect(tom).toHaveAttribute("aria-pressed", "true", { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  const preview = card.getByRole("figure", { name: "Så blir dokumentet: Tom" });
  await expect(preview).toContainText("Möte");
  await expect(preview).toContainText("Övriga punkter");
  await expect(preview).not.toContainText("Godkänn dagordning");
  await expect(card.getByRole("link", { name: "Starta mötet" })).toHaveAttribute("href", `/meetings/ny/${org.id}?mall=k-tom`);
  await expectNoOverflow(page);

  const shown = await previewLines(page);
  expect(shown).toEqual(["Möte", "Agenda", "Övriga punkter"]);
  const docId = await startFromCard(page, org);
  await expect.poll(() => fake.docText(docId), { timeout: 30_000 }).toContain("Övriga punkter");
  const text = await fake.docText(docId);
  for (const line of shown) expect(text, `preview line "${line}" in the Doc`).toContain(line);
  expect(text).not.toContain("Godkänn dagordning");

  // The meeting runs in Tom (the format row the start ensured for it).
  const { data: meeting } = await db.from("meetings").select("id, layout, format_profile_id").eq("org_id", org.id).order("started_at", { ascending: false }).limit(1).single();
  expect(meeting?.layout).toBe("format");
  const { data: row } = await db.from("format_profiles").select("kind").eq("id", meeting!.format_profile_id).single();
  expect(row?.kind).toBe("tom");

  // The last template used here is preselected next time (read from that meeting, in the DB).
  // Ended long enough ago that the card is back to the next meeting (not "just ended").
  const { error: endError } = await db
    .from("meetings")
    .update({ status: "done", end_status: "done", ended_at: new Date(Date.now() - 3 * 86_400_000).toISOString() })
    .eq("id", meeting!.id);
  expect(endError).toBeNull();
  await page.goto(org.url);
  await expect(page.locator('section[data-hero="unprepared"]').getByRole("group", { name: "Mall" }).getByRole("button", { name: "Tom" })).toHaveAttribute("aria-pressed", "true");
});

test("Nästa möte in a Företag: the same page and picker, and Tom starts a Tom Doc @phone", async ({ signedIn, newEmail, db }) => {
  const admin = newEmail("vd");
  // A company (0050) as "Skapa en organisation" makes it (seeded as foretag.spec.ts's seedCompany does).
  const name = `Testbolag ${Date.now().toString(36)}`;
  const created = await db.rpc("create_foretag", { p_user: await ensureUser(db, admin), p_name: name, p_root_name: "Ledning", p_person_name: "Vera VD" });
  if (created.error) throw new Error(`seed company: ${created.error.message}`);
  const org: SeededOrg = { id: created.data as string, name, inviteCode: "", url: `/orgs/${created.data as string}` };
  const { page } = await signedIn(admin, org.url);

  // No förening/företag difference: the card shows the page and its templates (Standard preselected).
  const card = page.locator('section[data-hero="unprepared"]');
  const picker = card.getByRole("group", { name: "Mall" });
  await expect(picker.getByRole("button", { name: "Standard" })).toHaveAttribute("aria-pressed", "true");
  await expect(card.getByRole("figure", { name: "Så blir dokumentet: Standard" })).toBeVisible();

  await pick(picker.getByRole("button", { name: "Tom" }));
  const preview = card.getByRole("figure", { name: "Så blir dokumentet: Tom" });
  await expect(preview).toContainText("Övriga punkter");
  await expect(card.getByRole("link", { name: "Starta mötet" })).toHaveAttribute("href", `/meetings/ny/${org.id}?mall=k-tom`);
  await expectNoOverflow(page);
  await expectAccessible(page);

  // The start screen is still the company's ("Möte för"); the Doc it makes is the page shown.
  const shown = await previewLines(page);
  expect(shown).toEqual(["Möte", "Agenda", "Övriga punkter"]);
  const docId = await startFromCard(page, org);
  await expect.poll(() => fake.docText(docId), { timeout: 30_000 }).toContain("Övriga punkter");
  const text = await fake.docText(docId);
  for (const line of shown) expect(text, `preview line "${line}" in the Doc`).toContain(line);
  expect(text).not.toContain("Diskuterat");

  // The meeting runs in Tom (who it is for stays the start screen's "Möte för", foretag.spec.ts).
  const { data: meeting } = await db.from("meetings").select("layout, format_profile_id, private").eq("org_id", org.id).single();
  expect(meeting).toMatchObject({ layout: "format", private: false });
  const { data: row } = await db.from("format_profiles").select("kind").eq("id", meeting!.format_profile_id).single();
  expect(row?.kind).toBe("tom");
});

test("Senaste mötet: Starta möte opens the same page under the recent meeting, and starts that Doc @phone", async ({ seedOrg, signedIn, newEmail, db }) => {
  const admin = newEmail("ordf");
  const org = await veckomoteOrg(seedOrg, db, admin);
  // A meeting that ended about an hour ago: it stays the card.
  const recent = await seedMeeting(db, org, { startedBy: admin, daysAgo: 0.1 });
  const { page } = await signedIn(admin, org.url);

  const card = page.locator('section[data-hero="ended"]');
  await expect(card).toContainText("Senaste mötet");
  await expect(card.getByRole("link", { name: "Se beslut och uppgifter" })).toBeVisible();
  // Closed on load: no page, nothing reserved, the recent meeting is the card.
  await expect(card.getByRole("figure")).toHaveCount(0);
  const open = card.getByRole("button", { name: "Starta möte" });
  await expect(open).toHaveAttribute("aria-expanded", "false");
  await expect(async () => {
    await open.click({ timeout: 2000 });
    await expect(card.getByRole("region", { name: "Nytt möte" })).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  // The toggle gives way to the page's own start; the recent meeting stays above it.
  await expect(card.getByRole("button", { name: "Starta möte" })).toHaveCount(0);
  await expect(card.getByRole("link", { name: "Se beslut och uppgifter" })).toBeVisible();

  const panel = card.getByRole("region", { name: "Nytt möte" });
  await pick(panel.getByRole("group", { name: "Mall" }).getByRole("button", { name: "Veckomöte" }));
  await expect(panel.getByRole("figure", { name: "Så blir dokumentet: Veckomöte" })).toContainText("Godkänn dagordning");
  await expect(panel.getByRole("link", { name: "Starta mötet" })).toHaveAttribute("href", /\?mall=f-[0-9a-f-]{36}$/);
  await expectNoOverflow(page);
  await expectAccessible(page);

  const shown = await previewLines(page, "ended");
  const docId = await startFromCard(page, org, { state: "ended", except: [recent.docId] });
  await expect.poll(() => fake.docText(docId), { timeout: 30_000 }).toContain("Godkänn dagordning");
  const text = await fake.docText(docId);
  expect(shown.length).toBeGreaterThan(4);
  for (const line of shown) expect(text, `preview line "${line}" in the Doc`).toContain(line);
});
