import { auditBorders, formatOffenders } from "../border-audit";
import { expect, expectAccessible, seedMeeting, test } from "../fixtures";

const must = <T>(what: string, r: { data: T; error: { message: string } | null }): T => {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r.data;
};

// Goals are gone and so is Översikt: "Läs in gamla protokoll" is a quiet button under the meetings
// on Möten (admins only). Stored goals and goal suggestions stay in the database and show nowhere.
// The file upload itself is no-drive.spec.ts's "old protocols uploaded as files on Möten".

test("Läs in gamla protokoll sits on Möten for admins; goals show nowhere; ?flik=oversikt lands on Möten @phone", async ({ page, seedOrg, newEmail, signedIn, db }) => {
  const member = newEmail("medlem");
  const org = await seedOrg({ members: [member], people: ["Anna Berg"] });
  const meeting = await seedMeeting(db, org, { daysAgo: 2 });
  // Data from before goals were removed (service role): kept, never shown.
  must("suggest", await db.rpc("add_goal_suggestions", { p_meeting_id: meeting.id, p_goals: [{ title: "Sextio medlemmar till mars", quote: "Vårt mål är sextio medlemmar till mars." }] }));

  await page.goto(`${org.url}?flik=oversikt`);
  await expect(page).toHaveURL(new RegExp(`/orgs/${org.id}$`));
  const tabs = page.getByRole("navigation", { name: "Organisationens vyer" });
  await expect(tabs.getByRole("link")).toHaveText(["Möten", "Inställningar"]);
  await expect(page.getByRole("button", { name: "Läs in gamla protokoll" })).toBeVisible();
  await expect(page.getByText("Sextio medlemmar till mars")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Mål", exact: true })).toHaveCount(0);
  await expectAccessible(page);
  expect(formatOffenders("moten-import", await auditBorders(page))).toEqual([]);

  // One click opens it.
  const region = page.getByRole("region", { name: "Läs in gamla protokoll" });
  await expect(async () => {
    if (!(await region.isVisible())) await page.getByRole("button", { name: "Läs in gamla protokoll" }).click({ timeout: 2000 });
    await expect(region).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 30_000 });
  expect(formatOffenders("moten-import-open", await auditBorders(page))).toEqual([]);

  // A member: no import, no goals.
  const other = await signedIn(member, org.url);
  await expect(other.page.getByRole("heading", { name: "Personer" })).toBeVisible();
  await expect(other.page.getByRole("button", { name: "Läs in gamla protokoll" })).toHaveCount(0);
  await expect(other.page.getByText("Sextio medlemmar till mars")).toHaveCount(0);
});

test("Google's consent coming back to an old Översikt link opens the import on Möten", async ({ page, seedOrg }) => {
  const org = await seedOrg();
  await page.goto(`${org.url}?flik=oversikt&import=1&drive=nej`);
  await expect(page).toHaveURL(new RegExp(`/orgs/${org.id}\\?import=1&drive=nej$`));
  await expect(page.getByRole("region", { name: "Läs in gamla protokoll" })).toBeVisible();
  // The protokoll route (where Google's consent returns) lands there too.
  await page.goto(`/orgs/${org.id}/protokoll?drive=nej`);
  await expect(page).toHaveURL(new RegExp(`/orgs/${org.id}\\?import=1&drive=nej$`));
  await expect(page.getByRole("region", { name: "Läs in gamla protokoll" })).toBeVisible();
});
