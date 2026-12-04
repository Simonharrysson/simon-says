import type { Page } from "@playwright/test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { expect, expectAccessible, fake, queuePick, seedMeeting, test, type SeededOrg } from "../fixtures";

// "Spara i Google Docs" (PR D, 0094): the protocol lives in Simon Says; when an org turns the export
// on, a meeting's final protocol is copied ONCE into a new Doc in the org's meeting folder, with the
// org's own Drive account, after the meeting ends. Off (the default): no Doc at all. A failed export
// shows one quiet line on the meeting page, and "Försök igen" makes exactly one Doc. The fake
// answers Google's consent for styrelsen@forening.e2e.test; every line is fictional.

const ACCOUNT = "styrelsen@forening.e2e.test";
const DECISION = "Vårfesten hålls den 14 maj i Kårallen";
const TASK = "Boka lokalen till vårfesten";

/**
 * A meeting started since PR D, still running, with a decision and a task in its document. Started
 * by a fresh account (`starter`), so the shared admin never holds a live meeting other specs trip on.
 */
async function runningMeeting(db: SupabaseClient, org: SeededOrg, starter: string) {
  return seedMeeting(db, org, {
    startedBy: starter,
    status: "live",
    daysAgo: 0.02,
    noDoc: true,
    title: `Exportmöte ${org.name}`,
    items: [
      { section: "decision", text: DECISION },
      { section: "action", text: TASK, owner: "Anna Berg" },
    ],
  });
}

/** Avsluta (the end route, as the live page calls it), then wait for the final pass. */
async function endMeeting(page: Page, db: SupabaseClient, meetingId: string) {
  const res = await page.request.post(`/api/meetings/${meetingId}/end`, { data: {} });
  expect(res.status()).toBe(200);
  await expect.poll(async () => (await db.from("meetings").select("status").eq("id", meetingId).single()).data?.status, { timeout: 60_000 }).toBe("done");
}

/** Inställningar › Möten with the export on: connect the org's Google account and pick its meeting folder. */
async function connectDrive(page: Page, db: SupabaseClient, org: SeededOrg): Promise<string> {
  await page.goto(`${org.url}?flik=installningar&del=moten`);
  await expect(page.getByRole("switch", { name: "Spara i Google Docs" })).toHaveAttribute("aria-checked", "true");
  await page.getByRole("button", { name: "Koppla Google-konto" }).click();
  await expect(page).toHaveURL(/flik=installningar&del=moten&drivekonto=ok/);
  const folder = await fake.createDoc({ name: `Protokoll ${org.name}`, mimeType: "application/vnd.google-apps.folder", owner: ACCOUNT });
  await queuePick(page, [{ id: folder.id, name: folder.name, mimeType: "application/vnd.google-apps.folder" }]);
  await page.getByRole("button", { name: `Välj mapp i ${ACCOUNT}` }).click();
  await expect.poll(async () => (await db.from("orgs").select("meeting_folder_id").eq("id", org.id).single()).data?.meeting_folder_id, { timeout: 20_000 }).toBe(folder.id);
  await expect.poll(async () => (await db.from("org_drive_accounts").select("folder_id").eq("org_id", org.id).single()).data?.folder_id, { timeout: 20_000 }).toBe(folder.id);
  return folder.id;
}

/** The Docs in the fake named after this org's meetings (the export is named after the meeting's title). */
const orgDocs = async (org: SeededOrg) => (await fake.files(org.name)).filter((f) => f.mimeType === "application/vnd.google-apps.document" && !f.trashed);

test("off (the default): a meeting ends and no Doc is made anywhere", async ({ page, seedOrg, db, newEmail }) => {
  const org = await seedOrg({ people: ["Anna Berg"] });
  const { id } = await runningMeeting(db, org, newEmail("export-av"));
  await endMeeting(page, db, id);

  const { data } = await db.from("meetings").select("doc_id, google_export_status, google_export_doc_id").eq("id", id).single();
  expect(data).toEqual({ doc_id: null, google_export_status: null, google_export_doc_id: null });
  expect(await orgDocs(org)).toHaveLength(0);
  await page.goto(`${org.url}/mote/${id}`);
  await expect(page.getByRole("region", { name: "Protokoll", exact: true })).toContainText(DECISION);
  await expect(page.getByRole("link", { name: "Öppna i Google Docs" })).toHaveCount(0);
  await expect(page.getByText("Kunde inte spara i Google Docs")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Öppna dokumentet" })).toHaveCount(0);
});

test("on: an admin signed in with identity only turns it on → Google's consent for the org's Drive account → folder → exactly one Doc @phone", async ({ seedOrg, db, newEmail, signedIn }) => {
  test.setTimeout(120_000);
  const admin = newEmail("export-admin");
  const org = await seedOrg({ admin, people: ["Anna Berg"] });
  const { page } = await signedIn(admin, `${org.url}?flik=installningar&del=moten`);
  const adminId = (await db.from("org_members").select("user_id").eq("org_id", org.id).eq("role", "admin").single()).data!.user_id as string;
  // Signed in without any Drive: no Google token stored.
  expect((await db.from("google_tokens").select("user_id").eq("user_id", adminId)).data).toEqual([]);

  // Turning it on first says which account to pick (a shared one, not the admin's own), then asks
  // Google (the org's Drive account, no login_hint); saved only once Google said yes.
  const exportSwitch = page.getByRole("switch", { name: "Spara i Google Docs" });
  await expect(exportSwitch).toHaveAttribute("aria-checked", "false");
  await expect(page.getByText("Google frågar om åtkomst till Drive när du slår på det.")).toBeVisible();
  await exportSwitch.click();
  await expect(page.getByText("Välj det Google-konto som organisationens dokument ska sparas i (helst ett gemensamt, inte ditt privata).")).toBeVisible();
  expect((await db.from("orgs").select("google_export").eq("id", org.id).single()).data?.google_export).toBe(false);
  await expectAccessible(page);
  await page.getByRole("button", { name: "Välj konto hos Google" }).click();
  await expect(page).toHaveURL(/flik=installningar&del=moten&drivekonto=ok/);
  await expect(exportSwitch).toHaveAttribute("aria-checked", "true");
  expect((await db.from("orgs").select("google_export").eq("id", org.id).single()).data?.google_export).toBe(true);
  // What the app asked Google for (every consent for this fictional account, parallel specs included).
  const asked = await fake.authorizations(ACCOUNT);
  expect(asked.length).toBeGreaterThan(0);
  for (const a of asked) expect(a).toMatchObject({ scope: "openid email https://www.googleapis.com/auth/drive.file", loginHint: null, includeGrantedScopes: null, accessType: "offline" });
  const { data: account } = await db.from("org_drive_accounts").select("google_email, folder_id").eq("org_id", org.id).single();
  expect(account).toEqual({ google_email: ACCOUNT, folder_id: null });
  // The Drive token belongs to the org's connection only, never stored as the admin's own.
  expect((await db.from("google_tokens").select("user_id").eq("user_id", adminId)).data).toEqual([]);
  await expectAccessible(page);

  // The meeting folder, picked in that account.
  const folder = await fake.createDoc({ name: `Protokoll ${org.name}`, mimeType: "application/vnd.google-apps.folder", owner: ACCOUNT });
  await queuePick(page, [{ id: folder.id, name: folder.name, mimeType: "application/vnd.google-apps.folder" }]);
  await page.getByRole("button", { name: `Välj mapp i ${ACCOUNT}` }).click();
  await expect.poll(async () => (await db.from("org_drive_accounts").select("folder_id").eq("org_id", org.id).single()).data?.folder_id, { timeout: 20_000 }).toBe(folder.id);
  const folderId = folder.id;

  const { id } = await runningMeeting(db, org, newEmail("export-pa"));
  await endMeeting(page, db, id);
  await expect.poll(async () => (await db.from("meetings").select("google_export_status").eq("id", id).single()).data?.google_export_status, { timeout: 30_000 }).toBe("done");

  // One Doc, in the org's folder, made by the org's account, holding the final protocol. Never the live Doc.
  const { data } = await db.from("meetings").select("doc_id, google_export_doc_id").eq("id", id).single();
  expect(data?.doc_id).toBeNull();
  const docs = await orgDocs(org);
  expect(docs).toHaveLength(1);
  expect(docs[0].id).toBe(data?.google_export_doc_id);
  const doc = await fake.doc(docs[0].id);
  expect(doc?.parents).toEqual([folderId]);
  expect(doc?.owner).toBe(ACCOUNT);
  const text = await fake.docText(docs[0].id);
  expect(text).toContain(`Exportmöte ${org.name}`);
  expect(text).toContain(DECISION);
  expect(text).toContain(TASK);

  // The meeting page links it; ending again (the cron's next attempt) never makes a second one.
  await page.goto(`${org.url}/mote/${id}`);
  await expect(page.getByRole("link", { name: "Öppna i Google Docs" })).toHaveAttribute("href", new RegExp(docs[0].id));
  await expect(page.getByText("Kunde inte spara i Google Docs")).toHaveCount(0);
  await expectAccessible(page);
  expect((await page.request.post(`/api/meetings/${id}/end`, { data: {} })).status()).toBe(200);
  expect((await page.request.post(`/api/meetings/${id}/google-export`)).status()).toBe(409);
  expect(await orgDocs(org)).toHaveLength(1);
});

test("turning it on, cancelled at Google (or before): the setting stays off with one quiet line, nothing stored", async ({ seedOrg, db, newEmail, signedIn }) => {
  const admin = newEmail("export-cancel");
  const org = await seedOrg({ admin });
  const { page } = await signedIn(admin, `${org.url}?flik=installningar&del=moten`);
  const exportSwitch = page.getByRole("switch", { name: "Spara i Google Docs" });

  // Avbryt on the account line: nothing happens, still off.
  await exportSwitch.click();
  await page.getByRole("button", { name: "Avbryt" }).click();
  await expect(exportSwitch).toHaveAttribute("aria-checked", "false");
  await expect(page.getByText("Välj det Google-konto som organisationens dokument ska sparas i", { exact: false })).toHaveCount(0);

  // Avbryt at Google: the consent screen answers access_denied.
  await page.route("**/o/oauth2/v2/auth**", (route) => {
    const asked = new URL(route.request().url());
    const back = new URL(asked.searchParams.get("redirect_uri") ?? "");
    back.searchParams.set("error", "access_denied");
    back.searchParams.set("state", asked.searchParams.get("state") ?? "");
    return route.fulfill({ status: 302, headers: { location: back.toString() } });
  });
  await exportSwitch.click();
  await page.getByRole("button", { name: "Välj konto hos Google" }).click();
  await expect(page).toHaveURL(/flik=installningar&del=moten&drivekonto=nej/);
  await expect(exportSwitch).toHaveAttribute("aria-checked", "false");
  await expect(page.getByText("Inte påslaget. Google gav ingen åtkomst till Drive.")).toBeVisible();
  // No folder card, no error banner: only the quiet line.
  await expect(page.getByRole("button", { name: "Koppla Google-konto" })).toHaveCount(0);
  expect((await db.from("orgs").select("google_export").eq("id", org.id).single()).data?.google_export).toBe(false);
  const { count } = await db.from("org_drive_accounts").select("org_id", { count: "exact", head: true }).eq("org_id", org.id);
  expect(count).toBe(0);
  await expectAccessible(page);
});

test("a failed export: the meeting ends fine, the page says so quietly, and Försök igen makes exactly one Doc @phone", async ({ page, seedOrg, db, newEmail }) => {
  test.setTimeout(120_000);
  const org = await seedOrg({ people: ["Anna Berg"] });
  // On, but no Drive account or folder yet: the export can't be written anywhere (never the starter's own Drive).
  expect((await db.from("orgs").update({ google_export: true }).eq("id", org.id)).error).toBeNull();
  const { id } = await runningMeeting(db, org, newEmail("export-fel"));
  await endMeeting(page, db, id);
  await expect.poll(async () => (await db.from("meetings").select("google_export_status").eq("id", id).single()).data?.google_export_status, { timeout: 30_000 }).toBe("failed");
  expect(await orgDocs(org)).toHaveLength(0);

  await page.goto(`${org.url}/mote/${id}`);
  await expect(page.getByRole("region", { name: "Protokoll", exact: true })).toContainText(DECISION);
  const line = page.getByRole("status").filter({ hasText: "Kunde inte spara i Google Docs" });
  await expect(line).toBeVisible();
  await expect(line.getByRole("button", { name: "Försök igen" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Öppna i Google Docs" })).toHaveCount(0);
  await expectAccessible(page);

  // Connected now; Försök igen writes the one Doc and the page links it.
  const folderId = await connectDrive(page, db, org);
  await page.goto(`${org.url}/mote/${id}`);
  // A click before hydration does nothing: again, only while the button is still there.
  const opened = page.getByRole("link", { name: "Öppna i Google Docs" });
  await expect(async () => {
    const retry = page.getByRole("button", { name: "Försök igen" });
    if (!(await opened.isVisible()) && (await retry.isVisible())) await retry.click({ timeout: 2000 });
    await expect(opened).toBeVisible({ timeout: 10_000 });
  }).toPass({ timeout: 40_000 });
  await expect(page.getByText("Kunde inte spara i Google Docs")).toHaveCount(0);
  const docs = await orgDocs(org);
  expect(docs).toHaveLength(1);
  expect((await fake.doc(docs[0].id))?.parents).toEqual([folderId]);
  expect(await fake.docText(docs[0].id)).toContain(DECISION);
  const { data } = await db.from("meetings").select("google_export_status, google_export_doc_id").eq("id", id).single();
  expect(data).toEqual({ google_export_status: "done", google_export_doc_id: docs[0].id });
});
