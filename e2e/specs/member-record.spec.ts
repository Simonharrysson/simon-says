import type { Page, TestInfo } from "@playwright/test";
import { auditBorders, formatOffenders } from "../border-audit";
import { SCRIPTED } from "../fakes/scripted";
import { ensureUser, expect, expectAccessible, fake, test } from "../fixtures";

// "Skriv inte i protokollet": a member who isn't the ordförande records the förening's meeting
// while someone else writes the protokoll by hand. The start screen has the switch on by default
// (not an admin) → no Google Doc is created or written (no Docs or Drive call with the member's
// grant) → the live page says the protokoll is left alone and shows the notes → another member
// opening Starta is offered "Mötet spelas redan in av … – följ med" (never a second recording)
// → Avsluta → the notes are on the meeting page for the förening (admin, members), never for
// someone outside it. Screenshots (light, dark) are attached and saved; every screen is audited
// for double borders.

async function shot(page: Page, info: TestInfo, name: string, offenders: string[]) {
  offenders.push(...formatOffenders(name, await auditBorders(page)));
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    const body = await page.screenshot({ fullPage: true, path: info.outputPath(`member-record-${name}-${info.project.name}-${scheme}.png`) });
    await info.attach(`${name}-${info.project.name}-${scheme}`, { body, contentType: "image/png" });
  }
  await page.emulateMedia({ colorScheme: "light" });
}

/** Google Docs or Drive calls made with this account's grant. */
const docCalls = async (email: string) => (await fake.googleRequests(email)).map((r) => `${r.method} ${r.path}`);

test("Skriv inte i protokollet: a member records without any Doc; the notes follow the meeting's audience @phone", async ({ seedOrg, newEmail, signedIn, db }, info) => {
  test.setTimeout(300_000);
  const admin = newEmail("ordf");
  const member = newEmail("medlem");
  const other = newEmail("kassor");
  const outsider = newEmail("utomstaende");
  const org = await seedOrg({ admin, members: [member, other], name: `LiU AIS ${Math.random().toString(36).slice(2, 6)}`, people: ["Mia Medlem", "Kim Kassör"] });
  // Mia is linked to her name in the list (as "Vem av dessa är du?" would).
  const memberId = await ensureUser(db, member);
  expect((await db.from("people").update({ member_user_id: memberId }).eq("org_id", org.id).eq("name", "Mia Medlem")).error).toBeNull();
  // The outsider has an account, in another förening.
  await seedOrg({ admin: outsider });
  const offenders: string[] = [];

  const { page } = await signedIn(member, `/meetings/ny/${org.id}`);
  if (info.project.name === "desktop") await page.setViewportSize({ width: 1440, height: 900 });

  // The start screen: the switch is on by default for a member, and says what it means.
  await expect(page.getByRole("heading", { name: "Innan ni börjar" })).toBeVisible();
  const noDoc = page.getByRole("switch", { name: "Skriv inte i protokollet" });
  await expect(noDoc).toBeChecked();
  await expect(page.getByText("Protokollet lämnas orört – anteckningarna finns här i Simon Says")).toBeVisible();
  // No agenda step while it is on (it would read the förening's Drive).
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
  const { data: row } = await db.from("meetings").select("doc_id, started_by, private, group_id").eq("id", meetingId).single();
  expect(row).toMatchObject({ doc_id: null, started_by: memberId, private: false, group_id: null });
  await page.getByRole("button", { name: "Klar, alla har sagt sitt namn" }).click();
  await expect(page.getByRole("heading", { name: "Namnrunda" })).toHaveCount(0, { timeout: 30_000 });

  // The live page: the notes, and that the protokoll is left alone.
  const notes = page.getByRole("region", { name: "Anteckningar", exact: true });
  await expect(notes.getByText(/^Protokollet lämnas orört – anteckningarna finns här i Simon Says/)).toBeVisible();
  await expect(notes.getByRole("link", { name: /Öppna dokumentet/ })).toHaveCount(0);
  await expect(notes.getByRole("listitem").filter({ hasText: SCRIPTED.decision }).first()).toContainText("Beslut:", { timeout: 90_000 });
  await expectAccessible(page);
  await shot(page, info, "live", offenders);

  // Another member opening Starta: follow along, never a second recording.
  const { page: kim } = await signedIn(other, `/meetings/ny/${org.id}`);
  if (info.project.name === "desktop") await kim.setViewportSize({ width: 1440, height: 900 });
  await expect(kim.getByRole("heading", { name: "Mötet spelas redan in av Mia Medlem" })).toBeVisible();
  await expect(kim.getByRole("link", { name: "Följ med" })).toHaveAttribute("href", `/meetings/${meetingId}`);
  await expect(kim.getByRole("button", { name: "Starta mötet" })).toHaveCount(0);
  await expectAccessible(kim);
  await shot(kim, info, "already-recording", offenders);

  await page.getByRole("button", { name: "Avsluta", exact: true }).click();
  await page.getByRole("dialog", { name: "Avsluta mötet?" }).getByRole("button", { name: "Avsluta mötet" }).click();
  await expect(page).toHaveURL(new RegExp(`/orgs/${org.id}/mote/${meetingId}$`), { timeout: 90_000 });
  await expect(page.getByText(SCRIPTED.decision).first()).toBeVisible();
  await expect(page.getByRole("link", { name: "Öppna dokumentet" })).toHaveCount(0);
  await shot(page, info, "meeting", offenders);

  // Not one Google Docs or Drive call with the member's grant, from the start screen to the end,
  // and no Doc named after the förening.
  expect(await docCalls(member)).toEqual([]);
  expect(await fake.files(org.name)).toHaveLength(0);
  expect((await db.from("meetings").select("doc_id").eq("id", meetingId).single()).data?.doc_id).toBeNull();

  // Who sees the notes: the meeting's audience, as for any meeting (the whole förening here).
  for (const [email, sees] of [
    [admin, true],
    [other, true],
    [outsider, false],
  ] as const) {
    const { page: p } = await signedIn(email, `/orgs/${org.id}/mote/${meetingId}`);
    if (sees) {
      await expect(p.getByText(SCRIPTED.decision).first(), email).toBeVisible({ timeout: 30_000 });
    } else {
      const res = await p.goto(`/orgs/${org.id}/mote/${meetingId}`);
      expect(res?.status(), email).toBe(404);
      await expect(p.getByText(SCRIPTED.decision)).toHaveCount(0);
    }
  }

  expect(offenders, offenders.join("\n")).toEqual([]);
});
