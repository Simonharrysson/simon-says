import type { Page } from "@playwright/test";
import { expect, expectAccessible, fake, test, type Fixtures, type SeededOrg } from "../fixtures";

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
async function previewLines(page: Page): Promise<string[]> {
  const lines = await page.locator('section[data-hero="unprepared"] figure [data-line]').allInnerTexts();
  return lines.map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
}

/** Start from the card through the consent step; the new Doc's id. */
async function startFromCard(page: Page, org: SeededOrg): Promise<string> {
  await page.locator('section[data-hero="unprepared"]').getByRole("link", { name: "Starta mötet" }).click();
  await expect(page.getByRole("heading", { name: "Innan ni börjar" })).toBeVisible();
  const consent = page.getByRole("checkbox", { name: CONSENT });
  await expect(async () => {
    await consent.check({ timeout: 2000 });
  }).toPass({ timeout: 30_000 });
  await page.getByRole("button", { name: "Starta mötet" }).click();
  await expect(page).toHaveURL(/\/meetings\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  await expect.poll(async () => (await fake.files(`Mötesprotokoll – ${org.name}`)).length, { timeout: 30_000 }).toBeGreaterThan(0);
  const [doc] = await fake.files(`Mötesprotokoll – ${org.name}`);
  return doc.id;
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

test("Nästa möte: picking Standard shows its sections, and the start makes that Doc", async ({ seedOrg, signedIn, newEmail, db }) => {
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
  for (const heading of ["Närvarande", "Beslut", "Att göra", "Diskuterat", "Pågår nu"]) await expect(preview).toContainText(heading);
  await expect(preview).not.toContainText("Godkänn dagordning");
  await expect(card.getByRole("link", { name: "Starta mötet" })).toHaveAttribute("href", `/meetings/ny/${org.id}?mall=k-enkel`);

  const shown = await previewLines(page);
  const docId = await startFromCard(page, org);
  await expect.poll(() => fake.docText(docId), { timeout: 30_000 }).toContain("Beslut");
  const text = await fake.docText(docId);
  expect(shown).toEqual(["Närvarande", "Beslut", "Att göra", "Diskuterat", "Pågår nu"]);
  for (const line of shown) expect(text, `preview line "${line}" in the Doc`).toContain(line);
  expect(text).not.toContain("Godkänn dagordning");
});
