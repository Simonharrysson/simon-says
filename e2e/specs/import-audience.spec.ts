import { auditBorders, formatOffenders } from "../border-audit";
import { expect, expectAccessible, test } from "../fixtures";

// "Vem ska se det här?" (0082): a förening with groups on (the tree) reads in old minutes as a
// file. The pick starts on "Bara jag"; the importer's Översikt counts the protocol, a member's
// does not, and the row is stored with that audience. Fictional data only.

test("import with Bara jag: shows in the importer's Översikt, not a member's @phone", async ({ seedOrg, newEmail, signedIn, db }, info) => {
  test.setTimeout(180_000);
  const admin = newEmail("audadmin");
  const member = newEmail("audmember");
  const org = await seedOrg({ admin, members: [member], name: `Schackklubben ${Math.random().toString(36).slice(2, 6)}`, people: ["Anna Berg"] });
  // Groups on (the tree) and documents in Simon Says: "Läs in gamla protokoll" opens the file upload.
  expect((await db.from("orgs").update({ groups_enabled: true, doc_mode: "simon_says" }).eq("id", org.id)).error).toBeNull();

  const { page } = await signedIn(admin, `${org.url}?flik=oversikt`);
  if (info.project.name === "desktop") await page.setViewportSize({ width: 1440, height: 900 });
  const who = page.getByRole("radiogroup", { name: "Vem ska se det här?" });
  // A click that lands before the page has hydrated opens nothing (the picker is client-only): again.
  // Only while the picker is still shut: once it opens, the button goes away.
  await expect(async () => {
    if (!(await who.isVisible())) await page.getByRole("button", { name: "Läs in gamla protokoll" }).click({ timeout: 2000 });
    await expect(who).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 30_000 });
  await expect(who.getByRole("radio", { name: "Bara jag" })).toHaveAttribute("aria-checked", "true");
  await expect(who.getByRole("radio", { name: "Admins" })).toHaveAttribute("aria-checked", "false");
  await expect(who.getByRole("radio", { name: "Alla i organisationen" })).toHaveAttribute("aria-checked", "false");

  const txt = ["Styrelsemöte 2025-09-02", "§1 Mötets öppnande", "§2 Beslut: hackathonet planeras till februari."].join("\n");
  await page.locator('input[type="file"]').setInputFiles([{ name: "Protokoll 2025-09-02.txt", mimeType: "text/plain", buffer: Buffer.from(txt, "utf8") }]);
  await expect(page.getByRole("list", { name: "Filer att läsa in" }).getByRole("listitem")).toHaveCount(1);
  await expectAccessible(page);
  expect(formatOffenders("audience", await auditBorders(page))).toEqual([]);
  await page.getByRole("button", { name: "Läs in 1 fil" }).click();

  // Done (one meeting is too few for goals), the protocol counts in the importer's Översikt.
  await expect(page.getByText(/1 protokoll inlästa\./)).toBeVisible({ timeout: 120_000 });
  await expect.poll(async () => (await db.from("history_protocols").select("audience").eq("org_id", org.id)).data).toEqual([{ audience: "me" }]);
  await page.reload();
  await expect(page.getByText(/1 importerat protokoll/)).toBeVisible();

  // A member's Översikt: nothing imported.
  const { page: memberPage } = await signedIn(member, `${org.url}?flik=oversikt`);
  await expect(memberPage.getByText("Mål kan föreslås efter de första mötena.")).toBeVisible();
  await expect(memberPage.getByText(/importerat protokoll|importerade protokoll/)).toHaveCount(0);
});
