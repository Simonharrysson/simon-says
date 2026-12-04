import type { Locator, Page } from "@playwright/test";
import { ensureUser, expect, expectAccessible, fake, seedMeeting, test, type Fixtures, type SeededOrg } from "../fixtures";

// The Nästa möte card shows the page "Starta mötet" will create, before it is created, for each
// template (Standard, the förening's own format). Since PR D the start makes no Google Doc: the
// meeting's Simon Says document follows the picked template. The check that the card can't lie:
// every agenda item the document starts with is one the preview showed.

const CONSENT = "Alla i rummet vet att mötet spelas in och transkriberas, att ljudet sparas i upp till 90 dagar och att de kan be om paus";

async function expectNoOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, "horizontal overflow in px").toBeLessThanOrEqual(0);
}

// lib/formats/standard.ts's Veckomöte, as data: that module loads the i18n JSON, which the
// Playwright runner can't import. The test compares the card with the document, never with this.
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

interface Started {
  id: string;
  layout: string;
  format_profile_id: string | null;
  section_ranges: Record<string, unknown> | null;
  agenda_outline: { key: string; label: string; role: string }[] | null;
}

/** Start from the card through the consent step: the new meeting (no Google Doc made, PR D). */
async function startFromCard(page: Page, org: SeededOrg, db: Fixtures["db"], opts: { state?: string } = {}): Promise<Started> {
  const before = (await fake.files(org.name)).length;
  await page.locator(`section[data-hero="${opts.state ?? "unprepared"}"]`).getByRole("link", { name: "Starta mötet" }).click();
  await expect(page.getByRole("heading", { name: "Innan ni börjar" })).toBeVisible();
  const consent = page.getByRole("checkbox", { name: CONSENT });
  await expect(async () => {
    await consent.check({ timeout: 2000 });
  }).toPass({ timeout: 30_000 });
  await page.getByRole("button", { name: "Starta mötet" }).click();
  await expect(page).toHaveURL(/\/meetings\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  const id = page.url().split("/").at(-1)!;
  const { data, error } = await db.from("meetings").select("id, layout, format_profile_id, section_ranges, agenda_outline, doc_id").eq("id", id).single();
  if (error) throw new Error(error.message);
  expect(data!.doc_id, "no Google Doc for a new meeting").toBeNull();
  expect((await fake.files(org.name)).length, "no Doc created in Drive").toBe(before);
  return data as Started;
}

/** Every agenda item the document starts with was shown by the preview. */
function expectItemsShown(started: Started, shown: string[]) {
  const labels = (started.agenda_outline ?? []).map((o) => o.label);
  expect(labels.length).toBeGreaterThan(0);
  for (const label of labels) expect(shown.some((l) => l.includes(label)), `document item "${label}" on the card`).toBe(true);
}

/** Press a picker button until it sticks (a click before hydration does nothing). */
async function pick(button: Locator) {
  await expect(async () => {
    await button.click({ timeout: 2000 });
    await expect(button).toHaveAttribute("aria-pressed", "true", { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
}

test("Nästa möte: the förening's format is preselected, its page is the document the start creates @phone", async ({ seedOrg, signedIn, newEmail, db }) => {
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
  // One primary action; Förbered (in the app, 0096) quietly beside it.
  await expect(card.getByRole("link", { name: "Starta mötet" })).toHaveAttribute("href", /\?mall=f-[0-9a-f-]{36}$/);
  await expect(card.getByRole("link", { name: /Förbered/ })).toHaveAttribute("href", `/orgs/${org.id}/forbered`);
  await expect(card).not.toContainText("Ingen dagordning");
  await expectNoOverflow(page);
  await expectAccessible(page);

  const shown = await previewLines(page);
  const started = await startFromCard(page, org, db);
  expect(started.layout).toBe("format");
  expect(shown.length).toBeGreaterThan(4);
  expectItemsShown(started, shown);
  expect(started.agenda_outline!.map((o) => o.label)).toContain("Godkänn dagordning");
  // One catch-all per agenda: Veckomöte's own "Övrigt", no "Övriga punkter" beside it.
  expect(shown.filter((l) => /Övrig/.test(l))).toEqual(["Övrigt"]);
  expect(started.agenda_outline!.map((o) => o.label).filter((l) => /Övrig/.test(l))).toEqual(["Övrigt"]);
});

test("Nästa möte: picking Standard shows the topic-led page (date, who was there, topics, Att göra), and the start makes that document", async ({ seedOrg, signedIn, newEmail, db }) => {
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
  // The meeting's own header (Standard has no info table, so no "Datum" label): the planned day
  // (today, no calendar event) and the time written when it starts; then Närvarande and Att göra.
  const today = new Intl.DateTimeFormat("sv-SE", { weekday: "long", day: "numeric", month: "long", timeZone: "Europe/Stockholm" }).format(new Date());
  await expect(preview).toContainText(`${today} · när ni startar`);
  for (const label of ["Närvarande", "Att göra"]) await expect(preview).toContainText(label);
  // No fixed v1 sections: the topics are written as the meeting goes.
  for (const gone of ["Beslut", "Diskuterat", "Pågår nu", "Godkänn dagordning"]) await expect(preview).not.toContainText(gone);
  await expect(card.getByRole("link", { name: "Starta mötet" })).toHaveAttribute("href", `/meetings/ny/${org.id}?mall=k-enkel`);

  const shown = await previewLines(page);
  // The preview's one text line is "Att göra", shown because its talking points hold a task.
  expect(shown).toEqual(["Att göra"]);
  const started = await startFromCard(page, org, db);
  // Topic-led in the Simon Says document: no fixed items, topics come as the meeting goes.
  expect(started.layout).toBe("v1");
  expect(started.section_ranges).toMatchObject({ app_topics: true });
  expect(started.agenda_outline ?? []).toEqual([]);
});

test("Nästa möte: picking Tom starts a near-blank document in that format, and Tom is preselected next time", async ({ seedOrg, signedIn, newEmail, db }) => {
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
  // Tom has no agenda heading, so the meeting's document writes none (the old Doc skeleton's "Agenda" fallback is gone).
  await expect(preview).not.toContainText("Agenda");
  await expect(card.getByRole("link", { name: "Starta mötet" })).toHaveAttribute("href", `/meetings/ny/${org.id}?mall=k-tom`);
  await expectNoOverflow(page);

  const shown = await previewLines(page);
  expect(shown).toEqual(["Möte", "Övriga punkter"]);
  const meeting = await startFromCard(page, org, db);
  expectItemsShown(meeting, shown);
  expect(meeting.agenda_outline!.map((o) => o.label)).not.toContain("Godkänn dagordning");

  // The meeting runs in Tom (the format row the start ensured for it).
  expect(meeting.layout).toBe("format");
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

test("Nästa möte in a Företag: the same page and picker, and Tom starts a Tom document @phone", async ({ signedIn, newEmail, db }) => {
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

  // The start screen is still the company's ("Möte för"); the document it makes is the page shown.
  const shown = await previewLines(page);
  expect(shown).toEqual(["Möte", "Övriga punkter"]);
  expectItemsShown(await startFromCard(page, org, db), shown);

  // The meeting runs in Tom (who it is for stays the start screen's "Möte för", foretag.spec.ts).
  const { data: meeting } = await db.from("meetings").select("layout, format_profile_id, private").eq("org_id", org.id).single();
  expect(meeting).toMatchObject({ layout: "format", private: false });
  const { data: row } = await db.from("format_profiles").select("kind").eq("id", meeting!.format_profile_id).single();
  expect(row?.kind).toBe("tom");
});

test("Senaste mötet: Starta möte opens the same page under the recent meeting, and starts that document @phone", async ({ seedOrg, signedIn, newEmail, db }) => {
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
  const started = await startFromCard(page, org, db, { state: "ended" });
  expect(started.id).not.toBe(recent.id);
  expect(shown.length).toBeGreaterThan(4);
  expectItemsShown(started, shown);
});
