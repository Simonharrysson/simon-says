import type { Page, TestInfo } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { Document, Packer, Paragraph } from "docx";
import mammoth from "mammoth";
import { extractText, getDocumentProxy } from "unpdf";
import { auditBorders, formatOffenders } from "../border-audit";
import { SCRIPTED } from "../fakes/scripted";
import { expect, expectAccessible, fake, seedMeeting, test } from "../fixtures";

// The protocol lives in Simon Says (PR D, every org): Inställningar › Möten has no place to choose,
// only "Spara i Google Docs" (off) → Starta möte (no agenda step, no Doc, no Google call) → the live
// page shows the running notes → Avsluta → the meeting page → Ladda ner as Word and as PDF (the
// scripted decision inside, the Swedish name) → Översikt: two old minutes uploaded as files → goals.
// Screenshots (light, dark) are attached; every screen is audited for double borders.

async function shot(page: Page, info: TestInfo, name: string, offenders: string[]) {
  offenders.push(...formatOffenders(name, await auditBorders(page)));
  await info.attach(`${name}-${info.project.name}-light`, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
  await page.emulateMedia({ colorScheme: "dark" });
  await info.attach(`${name}-${info.project.name}-dark`, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
  await page.emulateMedia({ colorScheme: "light" });
}

const must = <T>(what: string, r: { data: T; error: { message: string } | null }): T => {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r.data;
};

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

async function docxOf(lines: string[]): Promise<Buffer> {
  return Packer.toBuffer(new Document({ sections: [{ children: lines.map((l) => new Paragraph(l)) }] }));
}

/** A förening with its own admin, on a wide screen at desktop. */
async function setUp({ seedOrg, newEmail, signedIn }: Pick<Parameters<Parameters<typeof test>[2]>[0], "seedOrg" | "newEmail" | "signedIn">, info: TestInfo) {
  const admin = newEmail("nodrive");
  const org = await seedOrg({ admin, name: `Hook & Look ${Math.random().toString(36).slice(2, 6)}`, people: ["Anna Berg", "Erik Lund"] });
  const { page } = await signedIn(admin, org.url);
  if (info.project.name === "desktop") await page.setViewportSize({ width: 1440, height: 900 });
  return { admin, org, page };
}

// One flow in three tests, each on a förening of its own (none near its timeout): the mode, a
// meeting and its page; Ladda ner; old minutes as files → read, goals written by the admin.

test("Simon Says document: no Google in the settings or the start → live notes without a Doc → meeting page @phone", async ({ seedOrg, newEmail, signedIn, db }, info) => {
  test.setTimeout(180_000);
  const { org, page } = await setUp({ seedOrg, newEmail, signedIn }, info);
  const offenders: string[] = [];

  // Inställningar › Möten: no place to choose; Google only as the export, off by default, and no
  // folder or Drive account until it is turned on.
  await page.goto(`${org.url}?flik=installningar&del=moten`);
  await expect(page.getByRole("radiogroup", { name: "Var mötesdokumenten ligger" })).toHaveCount(0);
  await expect(page.getByRole("switch", { name: "Spara i Google Docs" })).toHaveAttribute("aria-checked", "false");
  await expect(page.getByRole("button", { name: "Välj en delad mapp" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Koppla Google-konto" })).toHaveCount(0);
  await expectAccessible(page);
  await shot(page, info, "settings", offenders);

  // Möten: Starta, and Förbered in the app (0096: no Doc, nothing in Google).
  await page.goto(org.url);
  await expect(page.locator('section[data-hero="unprepared"]').getByRole("link", { name: "Förbered nästa möte", exact: true })).toHaveAttribute("href", `/orgs/${org.id}/forbered`);
  await page.getByRole("link", { name: /^Starta mötet?$/ }).first().click();

  // The start screen: no agenda step, says where the notes go.
  await expect(page.getByRole("heading", { name: "Innan ni börjar" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Anteckningarna skrivs i Simon Says" })).toBeVisible();
  await expect(page.getByText(/^Nytt dokument i /)).toHaveCount(0);
  const consent = page.getByRole("checkbox", { name: "Alla i rummet vet att mötet spelas in och transkriberas, att ljudet sparas i upp till 90 dagar och att de kan be om paus" });
  await expect(async () => {
    await consent.check({ timeout: 2000 });
  }).toPass({ timeout: 30_000 });
  await expectAccessible(page);
  await shot(page, info, "start", offenders);
  await page.getByRole("button", { name: "Starta mötet" }).click();

  await expect(page.getByRole("heading", { name: "Namnrunda" })).toBeVisible({ timeout: 30_000 });
  await expect(page).toHaveURL(/\/meetings\/[0-9a-f-]{36}$/);
  const meetingId = page.url().split("/").at(-1)!;
  const { data: row } = await db.from("meetings").select("doc_id, layout").eq("id", meetingId).single();
  expect(row?.doc_id).toBeNull();
  expect(await fake.files(org.name)).toHaveLength(0);
  await page.getByRole("button", { name: "Klar, alla har sagt sitt namn" }).click();
  await expect(page.getByRole("heading", { name: "Namnrunda" })).toHaveCount(0, { timeout: 30_000 });

  // The running notes, the live surface's main content (no Doc to link to).
  const notes = page.getByRole("region", { name: "Anteckningar", exact: true });
  await expect(notes.getByText(/^Skrivs i Simon Says/)).toBeVisible();
  await expect(notes.getByRole("link", { name: /Öppna dokumentet/ })).toHaveCount(0);
  await expect(notes.getByRole("listitem").filter({ hasText: SCRIPTED.decision }).first()).toContainText("Beslut:", { timeout: 90_000 });
  await expectAccessible(page);
  await shot(page, info, "live", offenders);

  await page.getByRole("button", { name: "Avsluta", exact: true }).click();
  await page.getByRole("dialog", { name: "Avsluta mötet?" }).getByRole("button", { name: "Avsluta mötet" }).click();
  await expect(page).toHaveURL(new RegExp(`/orgs/${org.id}/mote/${meetingId}$`), { timeout: 90_000 });
  await expect(page.getByRole("heading", { name: "Protokoll", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Öppna dokumentet" })).toHaveCount(0);
  await expectAccessible(page);
  await shot(page, info, "meeting", offenders);

  expect(offenders, offenders.join("\n")).toEqual([]);
});

test("Ladda ner gives the meeting as Word and as PDF, without a Doc @phone", async ({ seedOrg, newEmail, signedIn, db }, info) => {
  test.setTimeout(120_000);
  const { admin, org, page } = await setUp({ seedOrg, newEmail, signedIn }, info);
  // An ended meeting without a Doc, with the decision and the task the live test's meeting gets.
  const { id: meetingId } = await seedMeeting(db, org, {
    startedBy: admin,
    daysAgo: 0,
    items: [
      { section: "decision", text: SCRIPTED.decision },
      { section: "action", text: SCRIPTED.action, owner: SCRIPTED.actionOwner },
    ],
  });
  must("no doc", await db.from("meetings").update({ doc_id: null }).eq("id", meetingId));
  await page.goto(`${org.url}/mote/${meetingId}`);
  await expect(page.getByRole("heading", { name: "Protokoll", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Öppna dokumentet" })).toHaveCount(0);

  // Ladda ner: Word, then PDF, named after the date and the förening, with the decision inside.
  for (const [item, ext] of [
    ["Word (.docx)", "docx"],
    ["PDF", "pdf"],
  ] as const) {
    await page.getByRole("button", { name: "Ladda ner" }).click();
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("menuitem", { name: new RegExp(`^${escape(item)}`) }).click()]);
    expect(download.suggestedFilename()).toMatch(new RegExp(`^Möte \\d{4}-\\d{2}-\\d{2} – ${escape(org.name)}\\.${ext}$`));
    const bytes = await readFile((await download.path())!);
    const text =
      ext === "docx"
        ? (await mammoth.extractRawText({ buffer: bytes })).value
        : (await extractText(await getDocumentProxy(new Uint8Array(bytes)), { mergePages: true })).text.replace(/\s+/g, " ");
    // The file follows the document (0096): the decision in place under its heading (Anteckningar),
    // with the document's ✓ in Word and in words in the PDF (its font has no ✓: never "?"); then the
    // tasks with their fields.
    const decision = ext === "docx" ? `✓ ${SCRIPTED.decision}` : `Beslut: ${SCRIPTED.decision}`;
    const at = (s: string) => text.indexOf(s);
    expect(at("Anteckningar")).toBeGreaterThan(-1);
    expect(at(decision)).toBeGreaterThan(at("Anteckningar"));
    expect(at("Uppgifter")).toBeGreaterThan(at(decision));
    expect(at(SCRIPTED.action)).toBeGreaterThan(at("Uppgifter"));
    expect(text).toContain(`Vem: ${SCRIPTED.actionOwner}`);
    if (ext === "pdf") expect(text).not.toContain("?");
  }

});

test("old protocols uploaded as files → read; the admin writes the goals @phone", async ({ seedOrg, newEmail, signedIn, db }, info) => {
  test.setTimeout(180_000);
  const { org, page } = await setUp({ seedOrg, newEmail, signedIn }, info);
  const offenders: string[] = [];

  // Översikt: old minutes as files (no Drive): one text file with two meetings, one Word file.
  await page.goto(`${org.url}?flik=oversikt`);
  await page.getByRole("button", { name: "Läs in gamla protokoll" }).click();
  await expect(page.getByText(/Ladda upp gamla protokoll som PDF, Word \(\.docx\) eller text/)).toBeVisible();
  const txt = ["Styrelsemöte 2025-09-02", "§1 Mötets öppnande", "§2 Beslut: hackathonet planeras till februari.", "", "Styrelsemöte 2025-09-16", "§1 Mötets öppnande", "§2 Att göra: Anna bokar lokal."].join("\n");
  await page.locator('input[type="file"]').setInputFiles([
    { name: "Protokoll hösten 2025.txt", mimeType: "text/plain", buffer: Buffer.from(txt, "utf8") },
    { name: "Styrelsemöte 2025-10-07.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: await docxOf(["Styrelsemöte 2025-10-07", "Närvarande: Anna Berg, Erik Lund", "Beslut: hackathonet planeras till februari.", "Att göra: Anna bokar lokal."]) },
  ]);
  const files = page.getByRole("list", { name: "Filer att läsa in" });
  await expect(files.getByRole("listitem")).toHaveCount(2);
  await expectAccessible(page);
  await shot(page, info, "upload", offenders);
  await page.getByRole("button", { name: "Läs in 2 filer" }).click();

  // Both read (3 meetings), the files gone from storage. No goals proposal follows (0095): the
  // admin writes the goal.
  await expect(page.getByText(/protokoll inlästa\./)).toBeVisible({ timeout: 120_000 });
  expect(await fake.claudeCalls("extract")).not.toHaveLength(0);
  await expect.poll(async () => (await db.from("history_protocols").select("drive_file_id").eq("org_id", org.id)).data?.length).toBe(3);
  const { data: left } = await db.storage.from("protocol-uploads").list(org.id);
  expect(left ?? []).toHaveLength(0);
  await expect(page.getByText(/3 inlästa gamla protokoll/)).toBeVisible();
  await page.getByRole("button", { name: "Lägg till mål" }).click();
  await page.getByLabel("Mål 1", { exact: true }).fill("Ett hackathon i februari");
  await page.getByRole("button", { name: "Spara målen" }).click();
  await expect(page.getByRole("list", { name: "Mål" })).toContainText("Ett hackathon i februari");
  await shot(page, info, "goals", offenders);

  expect(offenders, offenders.join("\n")).toEqual([]);
});
