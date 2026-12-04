import type { Page } from "@playwright/test";
import { expect, expectAccessible, fake, seedMeeting, test } from "../fixtures";

// Förbered möte, in the app (0096): the agenda is prepared in Simon Says (no Google Doc, nothing
// in Drive), saved by itself, preselected on the start screen, and the meeting's document starts
// from it: its points in order, the note under a point, last meeting's open task carried under
// "Från förra veckan". A point typed but never added still makes it (Simon's "Rekrytering" bug).
// Fictional data only.

const CONSENT = "Alla i rummet vet att mötet spelas in och transkriberas, att ljudet sparas i upp till 90 dagar och att de kan be om paus";

/** Swedish local day `days` from now (YYYY-MM-DD). */
const stockholmDay = (days = 0) =>
  new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Stockholm", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + days * 86_400_000));

/** Fill an input until the value sticks (typing before hydration is lost). */
async function fillHydrated(page: Page, label: string, value: string) {
  const input = page.getByLabel(label, { exact: true });
  await expect(async () => {
    await input.fill(value, { timeout: 2000 });
    await expect(input).toHaveValue(value, { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
}

test("Förbered möte: prepare in the app → start → the document begins with the prepared agenda @phone", async ({ seedOrg, signedIn, newEmail, db }) => {
  const email = newEmail("ordf");
  const org = await seedOrg({ admin: email, people: ["Anna Berg"] });
  await seedMeeting(db, org, { daysAgo: 7, noDoc: true, items: [{ section: "action", text: "Boka lokal till hackathonet", owner: "Anna Berg" }, { section: "decision", text: "Vi kör hackathon" }] });
  const today = stockholmDay();
  const { page } = await signedIn(email, `${org.url}/forbered?datum=${today}`);

  await expect(page.getByRole("heading", { name: "Förbered möte" })).toBeVisible();
  const agenda = page.getByRole("list", { name: "Dagordning" });
  // Från förra veckan, read live: the open task (text and owner), never the decision, never a status.
  await expect(agenda.getByText("Från förra veckan", { exact: true })).toBeVisible();
  await expect(agenda.getByText("Boka lokal till hackathonet")).toBeVisible();
  await expect(page.getByText("Vi kör hackathon")).toHaveCount(0);
  await expect(page.getByText(/försenad/i)).toHaveCount(0);
  await expectAccessible(page);

  // A point, with a note; saved by itself.
  await fillHydrated(page, "Lägg till punkt", "Budget för våren");
  await page.getByRole("button", { name: "Lägg till", exact: true }).click();
  await expect(agenda.getByRole("textbox", { name: /^Punkt \d+$/ }).last()).toBeVisible();
  await page.getByRole("button", { name: "Anteckning till Budget för våren" }).click();
  await page.getByRole("textbox", { name: "Anteckning till Budget för våren" }).fill("Anna visar siffrorna");
  await expect(page.getByRole("status").filter({ hasText: "Sparat" })).toBeVisible({ timeout: 15_000 });
  await expectAccessible(page);

  // Nothing in Google: no agenda Doc, the old table untouched.
  expect(await fake.files(`Dagordning – ${org.name}`)).toHaveLength(0);
  expect((await db.from("prepared_agendas").select("id").eq("org_id", org.id)).data ?? []).toHaveLength(0);

  // Typed, never added: still on the agenda when the page is left through "Starta mötet".
  await page.getByLabel("Lägg till punkt", { exact: true }).fill("Rekrytering");
  await page.getByRole("button", { name: "Starta mötet" }).click();
  await expect(page.getByRole("heading", { name: "Innan ni börjar" })).toBeVisible({ timeout: 30_000 });

  // The start screen: the prepared agenda, preselected.
  const prepared = page.getByRole("list", { name: "Förberedd dagordning" });
  await expect(prepared).toContainText("Budget för våren");
  await expect(prepared).toContainText("Rekrytering");
  await expect(page.getByRole("switch", { name: "Starta med den" })).toBeChecked();
  await expectAccessible(page);

  const consent = page.getByRole("checkbox", { name: CONSENT });
  await expect(async () => {
    await consent.check({ timeout: 2000 });
  }).toPass({ timeout: 30_000 });
  await page.getByRole("button", { name: "Starta mötet" }).click();
  await expect(page).toHaveURL(/\/meetings\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  const meetingId = page.url().split("/").at(-1)!;

  // The document begins with the prepared agenda: its points in order, the note under its point.
  const { data: meeting } = await db.from("meetings").select("doc_id, layout, agenda_outline").eq("id", meetingId).single();
  expect(meeting!.doc_id).toBeNull();
  expect(meeting!.layout).toBe("format");
  const outline = meeting!.agenda_outline as { key: string; label: string; role: string; note?: string }[];
  const labels = outline.map((o) => o.label);
  expect(labels).toContain("Från förra veckan");
  expect(labels.indexOf("Budget för våren")).toBeGreaterThan(labels.indexOf("Från förra veckan"));
  expect(labels.indexOf("Rekrytering")).toBeGreaterThan(labels.indexOf("Budget för våren"));
  expect(outline.find((o) => o.label === "Budget för våren")?.note).toBe("Anna visar siffrorna");
  // Last meeting's open task, carried under "Från förra veckan" at the start.
  const followup = outline.find((o) => o.role === "followup")!;
  const { data: carried } = await db.from("note_items").select("text, anchor").eq("meeting_id", meetingId).eq("anchor", followup.key);
  expect((carried ?? []).map((r) => r.text)).toContain("Boka lokal till hackathonet");
  // The prep is this meeting's now: never offered again.
  const { data: prep } = await db.from("meeting_preps").select("used_meeting_id, used_at").eq("org_id", org.id).single();
  expect(prep!.used_meeting_id).toBe(meetingId);
  expect(prep!.used_at).not.toBeNull();
  expect(await fake.files(org.name)).toHaveLength(0);
});

test("Förbered möte: any member may prepare; the card shows the agenda to every member", async ({ seedOrg, signedIn, newEmail, db }) => {
  const admin = newEmail("ordf");
  const member = newEmail("ledamot");
  const org = await seedOrg({ admin, members: [member] });
  const date = stockholmDay(3);

  // A member (not an admin) prepares: the same rule as starting a meeting.
  const { page } = await signedIn(member, `${org.url}/forbered?datum=${date}`);
  await fillHydrated(page, "Lägg till punkt", "Vårfesten");
  await page.getByRole("button", { name: "Lägg till", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Sparat" })).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: "Klart" }).click();
  await expect(page).toHaveURL(new RegExp(`/orgs/${org.id}`));

  // The admin's card: prepared, the agenda's page with its points, and "Ändra" back to the editor.
  const { page: adminPage } = await signedIn(admin, org.url);
  const card = adminPage.locator('section[data-hero="prepared"]');
  await expect(card).toBeVisible();
  await expect(card.getByRole("heading", { name: /^Förberett möte · / })).toBeVisible();
  await expect(card.getByRole("figure")).toContainText("Vårfesten");
  await expect(card.getByRole("link", { name: "Ändra" })).toHaveAttribute("href", `/orgs/${org.id}/forbered?datum=${date}`);
  await expectAccessible(adminPage);

  // "Starta mötet" before the agenda's day starts today's meeting: never another meeting's agenda.
  await expect(card.getByRole("link", { name: "Starta mötet" })).not.toHaveAttribute("href", /forberedd=/);
  await card.getByRole("link", { name: "Starta mötet" }).click();
  await expect(adminPage.getByRole("heading", { name: "Innan ni börjar" })).toBeVisible({ timeout: 30_000 });
  await expect(adminPage.getByRole("list", { name: "Förberedd dagordning" })).toHaveCount(0);

  // The saved row: the member's, the whole org's.
  const { data: rows } = await db.from("meeting_preps").select("slot, private, group_id, items").eq("org_id", org.id);
  expect(rows).toHaveLength(1);
  expect(rows![0]).toMatchObject({ slot: `date:${date}`, private: false, group_id: null });
});

// PR D's refusal stays: the old Doc route still writes nothing (no agenda Doc, no prepared_agendas row).
test("Förbered möte: the old agenda-Doc API still refuses (409 needs_drive), nothing in Google", async ({ page, seedOrg, db }) => {
  const org = await seedOrg({ people: ["Anna Berg"] });
  const draft = await page.request.get(`/api/orgs/${org.id}/prepare?typ=veckomote`);
  expect(draft.status()).toBe(409);
  expect((await draft.json()).error).toBe("needs_drive");
  const create = await page.request.post(`/api/orgs/${org.id}/prepare`, { data: { type: "veckomote", items: [{ label: "Rekrytering", on: true }] } });
  expect(create.status()).toBe(409);
  expect(await fake.files(`Dagordning – ${org.name}`)).toHaveLength(0);
  const { data: rows } = await db.from("prepared_agendas").select("id").eq("org_id", org.id);
  expect(rows ?? []).toHaveLength(0);
});

test("Förbered möte: the API refuses a past date and a stranger", async ({ page, seedOrg }) => {
  const org = await seedOrg();
  const items = [{ id: "followup", label: "Från förra veckan", role: "followup" }];
  const past = await page.request.put(`/api/orgs/${org.id}/forbered`, { data: { date: stockholmDay(-2), items } });
  expect(past.status()).toBe(400);
  const bad = await page.request.put(`/api/orgs/${org.id}/forbered`, { data: { date: stockholmDay(1), items: [{ id: "x", label: "Y", role: "boss" }] } });
  expect(bad.status()).toBe(400);
  const stranger = await page.request.put(`/api/orgs/00000000-0000-4000-8000-00000000abcd/forbered`, { data: { date: stockholmDay(1), items } });
  expect(stranger.status()).toBe(404);
});
