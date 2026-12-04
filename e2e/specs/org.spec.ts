import type { Page } from "@playwright/test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { OPERATORS } from "../env";
import { expect, expectAccessible, fake, openMoreFeatures, queuePick, seedMeeting, test } from "../fixtures";

// The förening page: the Mötesformat "Ändra" menu, settings, deleting a meeting and the förening,
// and the service admin's Testmöte menu (the Nästa möte card's "Mer"). Format, settings and Radera live in the sections of the
// admin's Inställningar tab (`?flik=installningar&del=…`).

/** The förening's Google account the e2e fake's consent screen picks (drive-account.spec.ts). */
const ACCOUNT = "styrelsen@forening.e2e.test";

/**
 * "Spara i Google Docs" on, then its folder card's only way in: "Koppla Google-konto" (the
 * förening's own account; the admin's own Drive is never offered, the export can't use it).
 */
async function connectOrgAccount(page: Page, db: SupabaseClient, orgId: string) {
  // PR D: the meeting folder is where "Spara i Google Docs" saves, shown only while that is on
  // (an org that turned it on before; turning it on now asks for the account first).
  await db.from("orgs").update({ google_export: true }).eq("id", orgId);
  await page.goto(`/orgs/${orgId}?flik=installningar&del=moten`);
  const folderPanel = page.locator("section", { has: page.getByRole("heading", { name: "Mötesdokument", exact: true }) });
  await expect(folderPanel.getByRole("button", { name: "Välj en delad mapp" })).toHaveCount(0);
  await folderPanel.getByRole("button", { name: "Koppla Google-konto" }).click();
  await expect(page).toHaveURL(/flik=installningar&del=moten&drivekonto=ok/);
  return folderPanel;
}

test("Fler funktioner: Ändra → Byt format; Möten: Välj mötesmapp in the Picker @phone", async ({ seedOrg, db, signedIn, newEmail }) => {
  // A new admin: signed in with identity only, no Drive grant of their own (since 2026-12-04).
  // The Picker opens the förening's account they connect, never asking for their own Drive.
  const email = newEmail("mapp");
  const org = await seedOrg({ admin: email });
  // The format (stadgar) sits in Fler funktioner; the link opens it.
  const { page } = await signedIn(email, `${org.url}?flik=installningar&del=funktioner`);
  const card = page.locator("section", { has: page.getByRole("heading", { name: "Mötesformat" }) });
  await expect(card).toBeVisible();

  await expectAccessible(page);
  await card.getByRole("button", { name: "Ändra" }).click();
  await expect(page.getByRole("menu")).toBeVisible();
  // (No axe while the menu is open: Radix aria-hides the page behind its modal menu, which axe
  // reports as focusable content under aria-hidden although focus is trapped in the menu.)
  await page.getByRole("menuitem", { name: /Byt format/ }).click();
  await card.getByLabel("Byt format").selectOption({ label: "Styrelseprotokoll" });
  await card.getByRole("button", { name: "Byt", exact: true }).click();
  await expect(card.getByText("Styrelseprotokoll", { exact: true })).toBeVisible();

  // Välj mötesmapp: the Picker, in the förening's account, hands back a folder of that account.
  const folderPanel = await connectOrgAccount(page, db, org.id);
  const folder = await fake.createDoc({ name: `Möten ${org.name}`, mimeType: "application/vnd.google-apps.folder", owner: ACCOUNT });
  await queuePick(page, [{ id: folder.id, name: folder.name, mimeType: "application/vnd.google-apps.folder" }]);
  await folderPanel.getByRole("button", { name: `Välj mapp i ${ACCOUNT}` }).click();
  await expect(folderPanel.getByText(folder.name)).toBeVisible({ timeout: 20_000 });
  const { data } = await db.from("orgs").select("meeting_folder_id").eq("id", org.id).single();
  expect(data?.meeting_folder_id).toBe(folder.id);
  // Opened in the förening's account: no consent for the admin's own Drive on the way.
  const opened = await page.evaluate(() => (window as unknown as { __e2ePickerOpened: { account: string }[] }).__e2ePickerOpened.at(-1));
  expect(opened?.account).toBe(ACCOUNT);
  await expect(page).not.toHaveURL(/drivefil=/);
});

test("a deep link ?flik=installningar&del=… opens that section on a fresh load, rendered by the server @phone", async ({ page, seedOrg }) => {
  const org = await seedOrg();
  const sections = [
    ["moten", "Möten"],
    ["efter-motet", "Efter mötet"],
    ["styrelsen", "Medlemmar"],
    ["radera", "Radera"],
  ] as const;
  for (const [id, name] of sections) {
    const url = `${org.url}?flik=installningar&del=${id}`;
    // The server's HTML already holds that section and no other (no flash of Organisationen, no CLS).
    const html = await (await page.request.get(url)).text();
    expect(html.match(/data-settings-section="[a-z-]+"/g), id).toEqual([`data-settings-section="${id}"`]);
    // A fresh load (a new document, not a client navigation) shows it, and the nav marks it.
    await page.goto("about:blank");
    await page.goto(url);
    const nav = page.getByRole("navigation", { name: "Inställningarnas delar" });
    await expect(nav.getByRole("link", { name, exact: true })).toHaveAttribute("aria-current", "true");
    await expect(nav.locator("a[aria-current]")).toHaveCount(1);
    await expect(page.locator(`[data-settings-section="${id}"]`)).toBeVisible();
    await expect(page.locator('[data-settings-section="foreningen"]')).toBeHidden();
    await expect(page).toHaveURL(new RegExp(`del=${id}`));
  }
});

test("the Picker opens inside the viewport on a scrolled page, a full-screen sheet on a phone @phone", async ({ page, seedOrg, db }) => {
  const org = await seedOrg();
  // The folder's Picker: "Spara i Google Docs" on and the förening's account connected.
  const button = (await connectOrgAccount(page, db, org.id)).getByRole("button", { name: `Välj mapp i ${ACCOUNT}` });
  await expect(button).toBeVisible();
  // Push the page down by a screen and a half and scroll to the button: the page is well scrolled
  // when the Picker opens, whatever the viewport.
  await page.evaluate(() => {
    const spacer = document.createElement("div");
    spacer.style.height = `${Math.round(window.innerHeight * 1.5)}px`;
    document.body.prepend(spacer);
    document.body.style.minHeight = `${window.innerHeight * 4}px`;
  });
  await button.evaluate((el) => el.scrollIntoView({ block: "center" }));
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(100);

  await page.evaluate(() => {
    (window as unknown as { __e2ePickerHold: boolean }).__e2ePickerHold = true;
  });
  await queuePick(page, null);
  await button.click();
  const dialog = page.locator(".picker-dialog");
  await expect(dialog).toBeVisible();
  const box = (await dialog.boundingBox())!;
  const vp = page.viewportSize()!;
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(vp.height + 0.5);
  expect(box.x + box.width).toBeLessThanOrEqual(vp.width + 0.5);
  if (vp.width <= 640) {
    // A phone: the whole screen.
    expect(Math.round(box.width)).toBe(vp.width);
    expect(Math.round(box.height)).toBe(vp.height);
  } else {
    // Centred, with room around it.
    expect(Math.abs(box.x + box.width / 2 - vp.width / 2)).toBeLessThan(2);
    expect(Math.abs(box.y + box.height / 2 - vp.height / 2)).toBeLessThan(2);
    expect(box.height).toBeLessThanOrEqual(vp.height - 32 + 0.5);
  }
  // The iframe fills the dialog's content.
  const frame = (await page.locator(".picker-dialog iframe").boundingBox())!;
  expect(frame.height).toBeGreaterThan(box.height * 0.9);
  // The backdrop covers the viewport.
  const bg = (await page.locator(".picker-dialog-bg").boundingBox())!;
  expect(bg).toMatchObject({ x: 0, y: 0 });

  await page.evaluate(() => (window as unknown as { __e2ePickerRelease: () => void }).__e2ePickerRelease());
  await expect(dialog).toHaveCount(0);
});

test("settings: rename the förening (Spara) and stop sharing the transcript (saved on change)", async ({ page, seedOrg, db }) => {
  const org = await seedOrg();
  await page.goto(`${org.url}?flik=installningar`);
  const details = page.locator("section", { has: page.getByRole("heading", { name: "Namn, ikon och om oss" }) });
  const newName = `${org.name} (ny)`;
  await details.getByRole("textbox", { name: "Namn", exact: true }).fill(newName);
  await details.getByRole("button", { name: "Spara", exact: true }).click();
  await expect(details.getByText("Sparat")).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toContainText(newName);

  // A switch saves on change, with the saved name (never a draft typed meanwhile). Sharing the
  // transcript sits in Fler funktioner (closed by default).
  await openMoreFeatures(page);
  const during = page.locator("section", { has: page.getByRole("heading", { name: "Dela och synas" }) });
  await during.getByRole("checkbox", { name: /Dela transkriptionen i dokumentet/ }).uncheck();
  await expect(during.getByText("Sparat")).toBeVisible();
  const { data } = await db.from("orgs").select("name, share_transcript, require_task_fields").eq("id", org.id).single();
  expect(data).toMatchObject({ name: newName, share_transcript: false, require_task_fields: true });

  // Fler funktioner is remembered: open again after a reload.
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toContainText(newName);
  await expect(page.getByRole("button", { name: /^Fler funktioner/ })).toHaveAttribute("aria-expanded", "true");
  await expect(during.getByRole("checkbox", { name: /Dela transkriptionen i dokumentet/ })).not.toBeChecked();
  await expectAccessible(page);

  // The account page.
  await page.goto("/installningar");
  // Every section starts closed; "Inloggad som" says the address in its header.
  await expect(page.getByRole("region", { name: "Inloggad som" }).getByText("admin@e2e.test").first()).toBeVisible();
  await expectAccessible(page);
});

test("delete a meeting, then the förening (confirm dialogs)", async ({ page, seedOrg, db }) => {
  const org = await seedOrg();
  const meeting = await seedMeeting(db, org, { daysAgo: 2, items: [{ section: "decision", text: "Ett beslut" }] });
  await page.goto(org.url);
  const meetings = page.getByRole("list", { name: "Möten" });
  await expect(meetings.getByRole("listitem")).toHaveCount(1);
  // The card is one target: it opens the meeting, where Radera lives.
  await expect(meetings.getByRole("button")).toHaveCount(0);
  await meetings.getByRole("link").click();
  await expect(page).toHaveURL(new RegExp(`/orgs/${org.id}/mote/${meeting.id}$`));

  const dialog = page.getByRole("dialog", { name: "Radera mötet?" });
  // A click that lands before the page has hydrated opens nothing (the menu is client-only): again.
  await expect(async () => {
    await page.getByRole("button", { name: /Radera mötet/ }).click({ timeout: 2000 });
    await expect(dialog).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 30_000 });
  await expect(dialog).toContainText("Google-dokumentet flyttas till papperskorgen i Drive (kan återställas i 30 dagar).");
  await expectAccessible(page);
  // Avbryt keeps it.
  await dialog.getByRole("button", { name: "Avbryt" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`/mote/${meeting.id}$`));

  await page.getByRole("button", { name: /Radera mötet/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Radera mötet" }).click();
  await expect(page.getByText("Mötet är raderat. Google-dokumentet ligger i papperskorgen i Drive")).toBeVisible();
  await expect(page.getByText("Inga möten än")).toBeVisible();
  const { count } = await db.from("meetings").select("id", { count: "exact", head: true }).eq("id", meeting.id);
  expect(count).toBe(0);
  // The Doc is in the Drive trash (recoverable), not gone.
  const doc = await fake.doc(meeting.docId);
  expect(doc?.trashed).toBe(true);

  // Radera organisationen (Inställningar) needs the name typed.
  await page.getByRole("navigation", { name: "Organisationens vyer" }).getByRole("link", { name: "Inställningar" }).click();
  await expect(page).toHaveURL(/flik=installningar/);
  await page.getByRole("navigation", { name: "Inställningarnas delar" }).getByRole("link", { name: "Radera" }).click();
  await page.getByRole("button", { name: "Radera organisationen" }).click();
  const confirm = page.getByRole("dialog", { name: `Radera ${org.name}?` });
  const go = confirm.getByRole("button", { name: "Radera för alltid" });
  await expect(go).toBeDisabled();
  await confirm.getByRole("textbox").fill(org.name);
  await go.click();
  await expect(page).toHaveURL(/\/orgs\?klart=raderad/);
  await expect(page.getByText("Organisationen är raderad.")).toBeVisible();
});

test("delete a meeting whose Doc cannot be trashed: the meeting still goes, the user is told", async ({ page, seedOrg, db }) => {
  const org = await seedOrg();
  const meeting = await seedMeeting(db, org, { daysAgo: 2 });
  // A Doc our grant cannot reach (gone, or not ours): Drive answers 404.
  await db.from("meetings").update({ doc_id: "e2e-missing-doc-0000000000" }).eq("id", meeting.id);
  // Radera lives on the meeting's page.
  await page.goto(`/orgs/${org.id}/mote/${meeting.id}`);
  // A click that lands before the page has hydrated opens nothing (as in the test above): again.
  const dialog = page.getByRole("dialog", { name: "Radera mötet?" });
  await expect(async () => {
    await page.getByRole("button", { name: /Radera mötet/ }).click({ timeout: 2000 });
    await expect(dialog).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 30_000 });
  await dialog.getByRole("button", { name: "Radera mötet" }).click();
  await expect(page.getByText("Mötet är raderat. Dokumentet kunde inte flyttas till papperskorgen – ta bort det i Drive.")).toBeVisible();
  await expect(page.getByText("Inga möten än")).toBeVisible();
  const { count } = await db.from("meetings").select("id", { count: "exact", head: true }).eq("id", meeting.id);
  expect(count).toBe(0);
});

test("Testmöte menu: Utan dagordning starts a replay, Avsluta mötet ends it from the Nästa möte card", async ({ seedOrg, signedIn, db }, testInfo) => {
  const operator = OPERATORS[testInfo.retry % OPERATORS.length];
  const org = await seedOrg({ admin: operator });
  const { page } = await signedIn(operator, org.url);
  // Testmöte lives in the Nästa möte card's quiet "Mer" menu, out of the way of Förbered and Starta.
  // No agenda is a normal state: the card is named after the meeting ("Möte · ons 2 dec").
  const card = page.getByRole("region", { name: /^Möte · / });
  await card.getByRole("button", { name: "Mer" }).click();
  await expect(page.getByRole("menuitem", { name: /Med dagordning/ })).toBeVisible();
  await page.getByRole("menuitem", { name: /Utan dagordning/ }).click();

  // The card turns live: "Ett möte pågår", and no "Mer" while it runs.
  const live = page.getByRole("region", { name: "Ett möte pågår" });
  await expect(live).toBeVisible({ timeout: 30_000 });
  await expect(live.getByText("Pågår", { exact: true })).toBeVisible();
  await expect(live.getByRole("button", { name: "Mer" })).toHaveCount(0);
  // The running meeting is the card above, never repeated among the meeting cards.
  await expect(page.getByRole("list", { name: "Möten" })).toHaveCount(0);
  const { data: m } = await db.from("meetings").select("id, doc_id, is_test").eq("org_id", org.id).single();
  expect(m?.is_test).toBe(true);
  // PR D: a Testmöte too runs in the Simon Says document, no Google Doc.
  expect(m?.doc_id).toBeNull();
  expect(await fake.files(org.name)).toHaveLength(0);

  await live.getByRole("button", { name: "Avsluta mötet" }).click();
  await page.getByRole("dialog", { name: "Avsluta mötet?" }).getByRole("button", { name: "Avsluta mötet" }).click();
  await expect(page.getByText("Mötet avslutas.")).toBeVisible();
  await expect.poll(async () => (await db.from("meetings").select("status").eq("id", m!.id).single()).data?.status, { timeout: 60_000 }).toBe("done");
});

test("an unknown förening is a real 404 with one header for a signed-in user", async ({ page }) => {
  const res = await page.goto("/orgs/00000000-0000-4000-8000-000000000001");
  expect(res?.status()).toBe(404);
  await expect(page.getByRole("heading", { name: "Här finns ingenting" })).toBeVisible();
  // One header, one <main>, no "Logga in" for someone signed in.
  await expect(page.getByRole("main")).toHaveCount(1);
  await expect(page.getByRole("link", { name: "Logga in" })).toHaveCount(0);
  await expectAccessible(page);
  expect((await page.goto("/orgs/inte-ett-id/forbered"))?.status()).toBe(404);
});

test.describe("signed out", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("a förening page sends to the login first, and back after signing in", async ({ page, seedOrg, nextLogin }) => {
    const org = await seedOrg();
    await page.goto(`${org.url}?flik=installningar`);
    // The way back keeps the tab (safeNextPath keeps a same-site query string).
    await expect(page).toHaveURL(new RegExp(`/login\\?next=${encodeURIComponent(`${org.url}?flik=installningar`)}$`));
    nextLogin.email = "admin@e2e.test";
    await page.getByRole("button", { name: "Logga in med Google" }).click();
    await expect(page).toHaveURL(new RegExp(`${org.url}\\?flik=installningar$`));
    await expect(page.getByText("Du är admin")).toBeVisible();
  });
});
