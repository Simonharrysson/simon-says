import type { Page } from "@playwright/test";
import { SCRIPTED } from "../fakes/scripted";
import { APP_URL } from "../env";
import { expect, expectAccessible, fake, test, type Fixtures, type SeededOrg } from "../fixtures";

// Starta möte → consent → name round → live with the fake ElevenLabs transcript (the fake mic
// plays a tone; the fake server commits a scripted line per second of audio) → the scripted
// Claude notes land in the meeting's Simon Says document (PR D: no Google Doc, no Google call) →
// Avsluta → the meeting is listed. And the Meet-like auto-end: nobody connected any more, the
// cron ends the meeting.

async function startMeeting(page: Page, org: SeededOrg, db: Fixtures["db"]): Promise<{ meetingId: string }> {
  await page.goto(org.url);
  await page.getByRole("link", { name: /^Starta mötet?$/ }).first().click();
  await expect(page.getByRole("heading", { name: "Innan ni börjar" })).toBeVisible();
  // No agenda step and no Doc: the notes are written in Simon Says.
  await expect(page.getByRole("heading", { name: "Anteckningarna skrivs i Simon Says" })).toBeVisible();
  await expect(page.locator("p").filter({ hasText: /^Nytt dokument i / })).toHaveCount(0);
  // The tick, retried until it sticks: a click before hydration does nothing.
  const consent = page.getByRole("checkbox", { name: "Alla i rummet vet att mötet spelas in och transkriberas, att ljudet sparas i upp till 90 dagar och att de kan be om paus" });
  await expect(async () => {
    await consent.check({ timeout: 2000 });
  }).toPass({ timeout: 30_000 });
  await expectAccessible(page);
  await page.getByRole("button", { name: "Starta mötet" }).click();

  // The name round opens on the meeting's own address.
  await expect(page.getByRole("heading", { name: "Namnrunda" })).toBeVisible({ timeout: 30_000 });
  await expect(page).toHaveURL(/\/meetings\/[0-9a-f-]{36}$/);
  const meetingId = page.url().split("/").at(-1)!;
  // Voices show up as the fake transcribes the tone.
  await expect(page.getByRole("list", { name: "Namn vi hört" }).getByRole("listitem").filter({ hasText: /Talare/ }).first()).toBeVisible({
    timeout: 30_000,
  });
  // No Google Doc anywhere (PR D).
  const { data } = await db.from("meetings").select("doc_id").eq("id", meetingId).single();
  expect(data?.doc_id).toBeNull();
  expect(await fake.files(org.name)).toHaveLength(0);
  return { meetingId };
}

/** The scripted notes reach the meeting's document rows (first tick, right after the first segments). */
async function expectNotesInDocument(db: Fixtures["db"], meetingId: string) {
  const texts = async () => ((await db.from("note_items").select("text").eq("meeting_id", meetingId)).data ?? []).map((r) => r.text as string).join("\n");
  await expect.poll(texts, { timeout: 60_000, message: "scripted decision in the document" }).toContain(SCRIPTED.decision);
  expect(await texts()).toContain(SCRIPTED.action);
}

// A starter may have one live meeting at a time (and a few starts an hour): every meeting spec
// starts as a fresh admin of its own förening.
async function freshStarter(
  seedOrg: Fixtures["seedOrg"],
  signedIn: Fixtures["signedIn"],
  newEmail: Fixtures["newEmail"],
  people: (string | { name: string; email?: string })[] = [],
) {
  const email = newEmail("ordf");
  const org = await seedOrg({ admin: email, people });
  const { page } = await signedIn(email, org.url);
  return { org, page };
}

test("Starta möte → namnrunda → live notes in the document → Avsluta → listed @phone", async ({ seedOrg, signedIn, newEmail, db }) => {
  // The whole loop, now also waiting for the decision in the live page's Anteckningar: more than
  // the default 90 s on a cold phone run.
  test.setTimeout(150_000);
  const { org, page } = await freshStarter(seedOrg, signedIn, newEmail, ["Anna Berg", "Erik Lund"]);
  const { meetingId } = await startMeeting(page, org, db);

  await page.getByRole("button", { name: "Klar, alla har sagt sitt namn" }).click();
  await expect(page.getByRole("heading", { name: "Namnrunda" })).toHaveCount(0, { timeout: 30_000 });
  await expectNotesInDocument(db, meetingId);
  // One calm surface: the running notes (the document itself, no Doc to open) beside the tasks.
  const notes = page.getByRole("region", { name: "Anteckningar", exact: true });
  // The decision as a ✓ line of the document (its accessible "Beslut:" with it).
  await expect(notes.getByRole("listitem").filter({ hasText: SCRIPTED.decision }).first()).toContainText("Beslut:", { timeout: 60_000 });
  await expect(notes.getByRole("link", { name: /Öppna dokumentet/ })).toHaveCount(0);
  await expectAccessible(page);

  await page.getByRole("button", { name: "Avsluta", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Avsluta mötet?" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Avsluta mötet" }).click();

  // The meeting ends on its page in the app: the live page says the notes are being finished,
  // then (once they are final) moves on by itself to /orgs/<id>/mote/<id> with the recap.
  await expect(page).toHaveURL(new RegExp(`/orgs/${org.id}/mote/${meetingId}$`), { timeout: 60_000 });
  const recap = page.getByRole("region", { name: "Mötet är avslutat" });
  await expect(recap).toBeVisible();
  await expect(recap.getByRole("definition").first()).toHaveText("1");
  await expect(page.getByRole("region", { name: "Protokoll", exact: true })).toContainText(SCRIPTED.decision);
  await expect(page.getByRole("link", { name: "Öppna dokumentet" })).toHaveCount(0);
  await expectAccessible(page);
  const { data } = await db.from("meetings").select("status, doc_id, google_export_status").eq("id", meetingId).single();
  expect(data).toMatchObject({ status: "done", doc_id: null, google_export_status: null });
  // Still no Doc: "Spara i Google Docs" is off by default.
  expect(await fake.files(org.name)).toHaveLength(0);
  // The live page's address of a finished meeting leads here too.
  await page.goto(`/meetings/${meetingId}`);
  await expect(page).toHaveURL(new RegExp(`/orgs/${org.id}/mote/${meetingId}$`));

  // Back on the förening: the Nästa möte card is the recap, with the way to the meeting's page. One
  // meeting, one title: its own (lib/meetings/title.ts), the same as its card below.
  const card = page.getByRole("region", { name: SCRIPTED.title });
  await expect.poll(async () => (await db.from("meetings").select("title").eq("id", meetingId).single()).data?.title).toBe(SCRIPTED.title);
  await page.goto(org.url);
  await expect(card).toContainText("Senaste mötet");
  await expect(card).toContainText("1 beslut · 1 uppgift");
  await expect(card.getByRole("link", { name: "Se beslut och uppgifter" })).toHaveAttribute("href", `/orgs/${org.id}/mote/${meetingId}`);
  // Below it the meeting cards. The admin may read the transcript, so the card shows the AI
  // summary's lines (0085, the fake's own strings) under the meeting's own title (never the AI's).
  const meetings = page.getByRole("list", { name: "Möten" });
  await expect(meetings.getByRole("listitem")).toHaveCount(1);
  const row = meetings.getByRole("listitem").first();
  await expect(row.getByRole("link", { name: SCRIPTED.title })).toHaveAttribute("href", `/orgs/${org.id}/mote/${meetingId}`);
  await expect(row.locator("[data-takeaway]")).toHaveText(["Beslut: Planeringen godkändes.", "Sammanfattning: Mötet gick igenom planeringen.", "Diskussion: Planeringen togs upp."]);
  await expect(page.getByText("Styrelsemöte – planering")).toHaveCount(0);
});

test("the live page is the document: a member edits a line, it is saved as theirs and the notes engine leaves it alone", async ({ seedOrg, signedIn, newEmail, db }) => {
  test.setTimeout(150_000);
  const { org, page } = await freshStarter(seedOrg, signedIn, newEmail, ["Anna Berg", "Erik Lund"]);
  const { meetingId } = await startMeeting(page, org, db);
  await page.getByRole("button", { name: "Klar, alla har sagt sitt namn" }).click();
  await expect(page.getByRole("heading", { name: "Namnrunda" })).toHaveCount(0, { timeout: 30_000 });
  await expectNotesInDocument(db, meetingId);

  const notes = page.getByRole("region", { name: "Anteckningar", exact: true });
  const line = notes.getByRole("listitem").filter({ hasText: SCRIPTED.decision }).first();
  await expect(line).toContainText("Beslut:", { timeout: 60_000 });
  // Keyboard only: focus the line, Enter opens it in place, new words, Enter saves.
  const edit = line.getByRole("button", { name: /, Ändra$/ });
  await edit.focus();
  await page.keyboard.press("Enter");
  const field = notes.getByRole("textbox", { name: "Text" });
  await expect(field).toBeFocused();
  const words = "Hackathonet blir den 21 februari i Kårallen";
  await field.fill(words);
  await expectAccessible(page);
  await page.keyboard.press("Enter");
  await expect(notes.getByRole("listitem").filter({ hasText: words })).toContainText("Beslut:");
  // Focus is back on the line.
  await expect(notes.getByRole("button", { name: new RegExp(`${words}, Ändra$`) })).toBeFocused();

  // A person's line (no Doc to write, PR D): marked as edited, and the next notes writes never rewrite it.
  // The page shows the edit at once (optimistic); the save lands a moment later (before PR D the
  // wait for the Doc covered this).
  const edited = async () => (await db.from("note_items").select("text, locked, edited_at").eq("meeting_id", meetingId).eq("text", words)).data ?? [];
  await expect.poll(async () => (await edited()).length, { timeout: 30_000, message: "the edit saved" }).toBe(1);
  const data = await edited();
  expect(data).toHaveLength(1);
  expect(data[0]).toMatchObject({ locked: true });
  expect(data[0].edited_at).toBeTruthy();
  const ticks = async () => (await db.from("meeting_events").select("id", { count: "exact", head: true }).eq("meeting_id", meetingId).eq("kind", "tick_ok")).count ?? 0;
  const after = await ticks();
  await expect.poll(ticks, { timeout: 60_000, message: "another notes write" }).toBeGreaterThan(after);
  const { data: still } = await db.from("note_items").select("text, locked").eq("meeting_id", meetingId).eq("text", words);
  expect(still).toEqual([{ text: words, locked: true }]);
  expect(await fake.files(org.name)).toHaveLength(0);
  await expect(notes.getByRole("listitem").filter({ hasText: words })).toBeVisible();
});

test("auto-end like Meet: no tab heard from, the cron ends the meeting", async ({ seedOrg, signedIn, newEmail, db, request }) => {
  const { org, page } = await freshStarter(seedOrg, signedIn, newEmail);
  const { meetingId } = await startMeeting(page, org, db);
  await page.getByRole("button", { name: "Hoppa över" }).click();
  await expectNotesInDocument(db, meetingId);

  // The laptop goes away: no more heartbeats (the page closes without Avsluta).
  await page.close({ runBeforeUnload: false });
  const gone = new Date(Date.now() - 60 * 60_000).toISOString();
  // A heartbeat the page sent just before it closed can still land (a slow server answers it
  // seconds later) and would make the tab look present again: set "gone" until it stays gone.
  await expect
    .poll(
      async () => {
        await db.from("meetings").update({ last_heartbeat_at: gone }).eq("id", meetingId);
        await new Promise((r) => setTimeout(r, 2_000));
        const { data } = await db.from("meetings").select("last_heartbeat_at").eq("id", meetingId).single();
        return data?.last_heartbeat_at ? new Date(data.last_heartbeat_at as string).toISOString() : null;
      },
      { timeout: 30_000 },
    )
    .toBe(gone);

  const res = await request.get(`${APP_URL}/api/cron/finalize`, { headers: { authorization: `Bearer ${process.env.E2E_CRON_SECRET}` } });
  expect(res.status()).toBe(200);
  const summary = (await res.json()) as { autoEnded: number };
  expect(summary.autoEnded).toBeGreaterThanOrEqual(1);

  const { data } = await db.from("meetings").select("status, ended_at, doc_id").eq("id", meetingId).single();
  expect(data).toMatchObject({ status: "done", doc_id: null });
});

test("a seeded meeting without speech is abandoned by the cron and can be continued", async ({ page, seedOrg, db, request }) => {
  const org = await seedOrg();
  const { data: m } = await db.from("meetings").insert({ org_id: org.id, doc_id: "fkseededdoc000000", notes_tab_id: "t.0", status: "live", started_at: new Date(Date.now() - 3_700_000).toISOString(), last_heartbeat_at: new Date(Date.now() - 3_600_000).toISOString() }).select("id").single();
  const res = await request.get(`${APP_URL}/api/cron/finalize`, { headers: { authorization: `Bearer ${process.env.E2E_CRON_SECRET}` } });
  expect(res.status()).toBe(200);
  const { data } = await db.from("meetings").select("status").eq("id", m!.id).single();
  expect(data?.status).toBe("abandoned");
  await page.goto(org.url);
  await expect(page.getByRole("list", { name: "Möten" })).toContainText("Avbrutet");
});
