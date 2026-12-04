import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { auditBorders, formatOffenders } from "../border-audit";
import { expect, expectAccessible, fake, test, type SeededOrg } from "../fixtures";

// Templates by upload (0093, spec 2026-12-02 §3): an admin uploads one old protocol, it becomes a
// template, the start card offers it under its name, the preview is the page the start makes, and
// the meeting runs in it: since PR D in the Simon Says document (no Google Doc, no Google call).
// Claude is the fake (its learn step echoes the file's structure). The protocol is fictional.

const CONSENT = "Alla i rummet vet att mötet spelas in och transkriberas, att ljudet sparas i upp till 90 dagar och att de kan be om paus";

const PROTOCOL = [
  "# Protokoll bokcirkeln 2025-03-04",
  "",
  "Protokoll fört vid ordinarie möte i Bokcirkeln Ekdala.",
  "",
  "| Datum | 2025-03-04 |",
  "|---|---|",
  "| Plats | Biblioteket |",
  "",
  "## Dagordning",
  "1. Mötets öppnande",
  "2. Månadens bok",
  "3. Övrigt",
  "",
  "## Att göra",
  "- Sekreterare: skicka protokollet",
  "",
  "Protokollet justeras vid nästa möte.",
  "Justerare: ________",
].join("\n");

/** Press a picker button until it sticks (a click before hydration does nothing). */
async function pick(button: Locator) {
  await expect(async () => {
    await button.click({ timeout: 2000 });
    await expect(button).toHaveAttribute("aria-pressed", "true", { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
}

/** The preview's written lines (title, headings, agenda items), in order. */
async function previewLines(page: Page): Promise<string[]> {
  const lines = await page.locator('section[data-hero="unprepared"] figure [data-line]').allInnerTexts();
  return lines.map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
}

/** A template seeded as the upload would leave it (service role): its file, its format, its row. */
async function seedTemplate(
  db: import("@supabase/supabase-js").SupabaseClient,
  org: SeededOrg,
  name: string,
  format: Record<string, unknown> = {},
): Promise<{ id: string; profileId: string }> {
  const id = randomUUID();
  const up = await db.storage.from("format-templates").upload(`${org.id}/${id}.md`, new Blob([PROTOCOL], { type: "text/markdown" }), { contentType: "text/markdown" });
  if (up.error) throw new Error(`seed file: ${up.error.message}`);
  const profile = {
    kind: "learned",
    title: "Protokoll padelklubben",
    infoTable: ["Datum", "Tid"],
    agendaHeading: "Dagordning",
    fixedAgendaItems: [{ key: "open", label: "Mötets öppnande", role: "procedural" }],
    numbering: "paragraph",
    tasksSection: null,
    notesSection: null,
    decisionPrefix: "Beslut:",
    taskStyle: "role-first",
    tone: "full-sentences",
    signatures: null,
    requiredItems: [],
    ...format,
  };
  const { data: row, error } = await db.from("format_profiles").insert({ org_id: org.id, kind: "learned", profile, is_default: false }).select("id").single();
  if (error || !row) throw new Error(`seed format: ${error?.message}`);
  const tpl = await db.from("format_templates").insert({ id, org_id: org.id, format_profile_id: row.id, name, file_kind: "md", file_size: PROTOCOL.length });
  if (tpl.error) throw new Error(`seed template: ${tpl.error.message}`);
  return { id, profileId: row.id as string };
}

test("Mallar: an admin uploads an old protocol; it becomes a template, offered and previewed on the start card, and the meeting runs in it", async ({ seedOrg, signedIn, newEmail, db }) => {
  const admin = newEmail("ordf");
  const org = await seedOrg({ admin });
  const { page } = await signedIn(admin, `${org.url}?flik=installningar&del=moten`);

  const panel = page.locator("section#mallar");
  await expect(panel.getByRole("heading", { name: "Mallar" })).toBeVisible();
  await expect(panel).toContainText("Inga egna mallar än.");
  await expectAccessible(page);
  expect(formatOffenders("Inställningar → Möten", await auditBorders(page)), "double borders").toEqual([]);

  await panel.locator('input[type="file"]').setInputFiles([{ name: "Protokoll mars.md", mimeType: "text/markdown", buffer: Buffer.from(PROTOCOL, "utf8") }]);
  // One light review step: the page it makes, then Spara mall. Nothing is saved before that.
  const review = panel.getByRole("group", { name: "Förhandsvisning av Protokoll bokcirkeln" });
  await expect(review).toBeVisible({ timeout: 30_000 });
  for (const line of ["Protokoll fört vid ordinarie möte i Bokcirkeln Ekdala.", "Mötets öppnande", "Protokollet justeras vid nästa möte.", "Justerare"]) await expect(review).toContainText(line);
  expect((await db.from("format_templates").select("id").eq("org_id", org.id)).data ?? []).toHaveLength(0);
  await expectAccessible(page);
  await review.getByRole("button", { name: "Spara mall" }).click();
  await expect(panel.getByRole("status")).toHaveText("Protokoll bokcirkeln är tillagd.", { timeout: 30_000 });
  const list = panel.getByRole("list", { name: "Era mallar" });
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await expect(list).toContainText("Protokoll bokcirkeln");
  await expect(list).toContainText("Markdown");
  // The learn step saw the file's structure, never its dates.
  const learn = await fake.claudeCalls("format-learn", "Protokoll bokcirkeln");
  expect(learn.length).toBeGreaterThan(0);
  for (const call of learn) {
    expect(call.text).toContain("Mötets öppnande");
    expect(call.text).not.toContain("2025-03-04");
    expect(call.text).not.toContain("Biblioteket");
    // Topics and the org's fixed wording never reach Claude.
    expect(call.text).not.toContain("Månadens bok");
    expect(call.text).not.toContain("justeras");
  }

  // The start card: the template under its name, its page, its ?mall=.
  await page.goto(org.url);
  const card = page.locator('section[data-hero="unprepared"]');
  const picker = card.getByRole("group", { name: "Mall" });
  await expect(picker.getByRole("button")).toHaveText(["Standard", "Tom", "Protokoll bokcirkeln"]);
  await pick(picker.getByRole("button", { name: "Protokoll bokcirkeln" }));
  const preview = card.getByRole("figure", { name: "Så blir dokumentet: Protokoll bokcirkeln" });
  for (const line of ["Protokoll bokcirkeln", "Protokoll fört vid ordinarie möte i Bokcirkeln Ekdala.", "Datum", "Dagordning", "Mötets öppnande", "Övrigt", "Att göra", "Protokollet justeras vid nästa möte."]) await expect(preview).toContainText(line);
  // Plats only when the meeting will fill it (a calendar location, the template's own text): here neither.
  await expect(preview).not.toContainText("Plats");
  await expect(preview).not.toContainText("Månadens bok");
  await expect(preview).not.toContainText("Biblioteket");
  const { data: tpl } = await db.from("format_templates").select("format_profile_id").eq("org_id", org.id).single();
  await expect(card.getByRole("link", { name: "Starta mötet" })).toHaveAttribute("href", `/meetings/ny/${org.id}?mall=f-${tpl!.format_profile_id}`);
  await expect(card.getByRole("link", { name: "Ladda upp mall" })).toBeVisible();

  // Start: the meeting runs in the template's format, in the Simon Says document (no Doc).
  const shown = await previewLines(page);
  expect(shown.length).toBeGreaterThan(4);
  await card.getByRole("link", { name: "Starta mötet" }).click();
  await expect(page.getByRole("heading", { name: "Innan ni börjar" })).toBeVisible();
  const consent = page.getByRole("checkbox", { name: CONSENT });
  await expect(async () => {
    await consent.check({ timeout: 2000 });
  }).toPass({ timeout: 30_000 });
  await page.getByRole("button", { name: "Starta mötet" }).click();
  await expect(page).toHaveURL(/\/meetings\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  const { data: meeting } = await db.from("meetings").select("id, layout, format_profile_id, doc_id, agenda_outline").eq("org_id", org.id).order("started_at", { ascending: false }).limit(1).single();
  expect(meeting).toMatchObject({ layout: "format", format_profile_id: tpl!.format_profile_id, doc_id: null });
  // The document's items are the template's (the keys and roles a Doc in it would have had).
  const labels = ((meeting!.agenda_outline ?? []) as { label: string }[]).map((o) => o.label);
  expect(labels).toContain("Mötets öppnande");
  expect(await fake.files(org.name)).toHaveLength(0);
  // The org's own wording is on the meeting's document, as it wrote it.
  await expect(page.getByText("Protokoll fört vid ordinarie möte i Bokcirkeln Ekdala.").first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Mötets öppnande").first()).toBeVisible();

  // The last template used is preselected next time.
  await db.from("meetings").update({ status: "done", end_status: "done", ended_at: new Date(Date.now() - 3 * 86_400_000).toISOString() }).eq("id", meeting!.id);
  await page.goto(org.url);
  await expect(page.locator('section[data-hero="unprepared"]').getByRole("group", { name: "Mall" }).getByRole("button", { name: "Protokoll bokcirkeln" })).toHaveAttribute("aria-pressed", "true");
});

test("Mallar: rename shows the new name on the start card; delete asks first and takes it away @phone", async ({ seedOrg, signedIn, newEmail, db }) => {
  const admin = newEmail("ordf");
  const org = await seedOrg({ admin });
  const seeded = await seedTemplate(db, org, "Padel");
  const { page } = await signedIn(admin, `${org.url}?flik=installningar&del=moten`);

  const panel = page.locator("section#mallar");
  const row = panel.getByRole("listitem").filter({ hasText: "Padel" });
  await expect(async () => {
    await row.getByRole("button", { name: "Byt namn på Padel" }).click({ timeout: 2000 });
    await expect(panel.getByRole("textbox", { name: "Byt namn på Padel" })).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  const input = panel.getByRole("textbox", { name: "Byt namn på Padel" });
  // A built-in's name is refused, in words.
  await input.fill("Standard");
  await panel.getByRole("button", { name: "Spara" }).click();
  await expect(panel.getByRole("alert")).toContainText("inte Standard eller Tom");
  await input.fill("Padelmöte");
  await panel.getByRole("button", { name: "Spara" }).click();
  await expect(panel.getByRole("listitem").filter({ hasText: "Padelmöte" })).toBeVisible();
  await expect(panel.getByRole("link", { name: "Visa fil för Padelmöte" })).toHaveAttribute("href", `/api/orgs/${org.id}/templates/${seeded.id}`);

  await page.goto(org.url);
  await expect(page.locator('section[data-hero="unprepared"]').getByRole("group", { name: "Mall" }).getByRole("button", { name: "Padelmöte" })).toBeVisible();

  await page.goto(`${org.url}?flik=installningar&del=moten`);
  await panel.getByRole("listitem").filter({ hasText: "Padelmöte" }).getByRole("button", { name: "Ta bort" }).click();
  const dialog = page.getByRole("dialog", { name: "Ta bort Padelmöte?" });
  await expect(dialog).toContainText("Möten som redan använt den ändras inte.");
  await expectAccessible(page);
  await dialog.getByRole("button", { name: "Ta bort" }).click();
  await expect(panel).toContainText("Inga egna mallar än.");
  const { data: gone } = await db.from("format_templates").select("deleted_at").eq("id", seeded.id).single();
  expect(gone?.deleted_at).not.toBeNull();
  expect((await db.storage.from("format-templates").download(`${org.id}/${seeded.id}.md`)).error).not.toBeNull();

  await page.goto(org.url);
  await expect(page.locator('section[data-hero="unprepared"]').getByRole("group", { name: "Mall" }).getByRole("button")).toHaveText(["Standard", "Tom"]);
});

test("Mallar: a template still under its automatic name asks admins, gently, for one; each says what tells it apart, here and on the start card", async ({ seedOrg, signedIn, newEmail, db }) => {
  const admin = newEmail("ordf");
  const org = await seedOrg({ admin });
  // As the backfill left them (0093): two learned formats with the same title, named "Ert format" and "Ert format 2".
  await seedTemplate(db, org, "Ert format");
  const second = await seedTemplate(db, org, "Ert format 2", {
    numbering: "numbered",
    fixedAgendaItems: [
      { key: "approve", label: "Godkänn dagordning", role: "procedural" },
      { key: "other", label: "Övrigt", role: "other", position: "last" },
    ],
  });
  const { page } = await signedIn(admin, `${org.url}?flik=installningar&del=moten`);

  const panel = page.locator("section#mallar");
  // Rows by what tells them apart (it stays through the rename).
  const first = panel.getByRole("listitem").filter({ hasText: "Mötets öppnande" });
  const row = panel.getByRole("listitem").filter({ hasText: "Agenda: Godkänn dagordning, Övrigt" });
  await expect(row).toContainText("Ert format 2");
  // What tells them apart, under each name (one catch-all each).
  await expect(first).toContainText("Agenda: Mötets öppnande, Övriga punkter · §-numrerad");
  await expect(row).toContainText("Agenda: Godkänn dagordning, Övrigt · numrerad");
  await expect(panel.getByRole("textbox", { name: "Ge mallen ett namn" })).toHaveCount(2);
  await expectAccessible(page);
  expect(formatOffenders("Inställningar → Möten → Mallar", await auditBorders(page)), "double borders").toEqual([]);

  // Named inline: saved as a rename, the prompt goes, nothing else is renamed.
  const input = row.getByRole("textbox", { name: "Ge mallen ett namn" });
  await expect(async () => {
    // Typed and sent only while the prompt is still there (a slow save may land after a retry starts).
    if (await input.isVisible()) {
      await input.fill("Styrelsemöte", { timeout: 2000 });
      await row.getByRole("button", { name: "Spara" }).click({ timeout: 2000 });
    }
    await expect(row).toContainText("Styrelsemöte", { timeout: 5000 });
  }).toPass({ timeout: 30_000 });
  await expect(panel.getByRole("textbox", { name: "Ge mallen ett namn" })).toHaveCount(1);
  const { data: names } = await db.from("format_templates").select("id, name").eq("org_id", org.id).order("created_at");
  expect(names?.map((n) => n.name).sort()).toEqual(["Ert format", "Styrelsemöte"]);
  expect(names?.find((n) => n.id === second.id)?.name).toBe("Styrelsemöte");

  // The start card: the name as given, and the chosen template's line under the picker.
  await page.goto(org.url);
  const card = page.locator('section[data-hero="unprepared"]');
  const picker = card.getByRole("group", { name: "Mall" });
  await pick(picker.getByRole("button", { name: "Styrelsemöte" }));
  await expect(card.getByText("Agenda: Godkänn dagordning, Övrigt · numrerad")).toBeVisible();
  await pick(picker.getByRole("button", { name: "Ert format" }));
  await expect(card.getByText("Agenda: Mötets öppnande, Övriga punkter · §-numrerad")).toBeVisible();
});
