import { expect, expectAccessible, test } from "../fixtures";

// Landing → Logga in med Google → create a förening → Kom igång (some steps done, some skipped)
// → the förening page. A brand-new user each time (a user may create at most two föreningar).
// The shared guide (0073) for a förening: Vad är ni? (Förening chosen), the förening's own steps
// as before, plus the calendar and the AI; no tree step (kom-igang.spec.ts: företag and annat).

// The whole guide, step by step, each saved on the server: longer than one page's default.
test.describe.configure({ timeout: 180_000 });

test.use({ storageState: { cookies: [], origins: [] } });

test("a new user signs in, creates a förening and goes through Kom igång @phone", async ({ page, nextLogin, newEmail }) => {
  nextLogin.email = newEmail("ny");
  const orgName = `Testföreningen ${Date.now().toString(36)}`;

  await page.goto("/");
  await page.getByRole("button", { name: "Kom igång gratis" }).first().click();
  await expect(page).toHaveURL(/\/orgs$/);
  await expect(page.getByRole("heading", { name: "Organisationer" })).toBeVisible();
  await expect(page.getByText("Du är inte med i någon organisation än")).toBeVisible();
  await expectAccessible(page);

  await page.getByLabel("Namn").fill(orgName);
  await page.getByRole("button", { name: "Skapa" }).click();
  await expect(page).toHaveURL(/\/kom-igang/);

  // 1. Vad är ni? A new förening starts as Förening.
  await expect(page.getByRole("heading", { name: "Vad är ni?" })).toBeVisible();
  await expect(page.getByText("Steg 1 av 9")).toBeAttached();
  await expect(page.getByRole("radio", { name: /Förening/ })).toHaveAttribute("aria-checked", "true");
  await expectAccessible(page);
  await page.getByRole("button", { name: "Fortsätt" }).click();

  // 2. Namn och logga
  await expect(page.getByRole("heading", { name: "Välkommen! Hur ser ni ut?" })).toBeVisible();
  await expect(page.getByLabel("Föreningens namn")).toHaveValue(orgName);
  await expectAccessible(page);
  await page.getByRole("button", { name: "Fortsätt" }).click();

  // 2. Styrelsen: add one person
  await expect(page.getByRole("heading", { name: "Vilka sitter i styrelsen?" })).toBeVisible();
  await page.getByLabel("Namn", { exact: true }).fill("Anna Berg");
  await page.getByLabel("Roll").fill("Ordförande");
  await page.getByRole("button", { name: "Lägg till", exact: true }).click();
  await expect(page.getByRole("list", { name: "Styrelsen" })).toContainText("Anna Berg");
  await expectAccessible(page);
  await page.getByRole("button", { name: "Fortsätt" }).click();

  // 4. Kalender: skip
  await expect(page.getByRole("heading", { name: "Koppla din kalender" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Koppla kalender" })).toBeVisible();
  await page.getByRole("button", { name: "Hoppa över" }).click();

  // 5. Mötesmapp: three tiles (Google Drive chosen; Ladda upp works, OneDrive coming), skip
  await expect(page.getByRole("heading", { name: "Var ska mötesdokumenten ligga?" })).toBeVisible();
  const places = page.getByRole("radiogroup", { name: "Var mötesdokumenten ligger" });
  await expect(places.getByRole("radio", { name: /Google Drive/ })).toHaveAttribute("aria-checked", "true");
  await expect(places.getByRole("radio", { name: /OneDrive/ })).toHaveAttribute("aria-disabled", "true");
  await expect(places.getByRole("radio", { name: /Ladda upp/ })).toHaveAttribute("aria-checked", "false");
  await expect(page.getByRole("button", { name: "Välj mapp i Google Drive" })).toBeVisible();
  await expectAccessible(page);
  await page.getByRole("button", { name: "Hoppa över" }).click();

  // 6. Format: keep Veckomöte
  await expect(page.getByRole("heading", { name: "Så brukar ni ha möten" })).toBeVisible();
  await page.getByRole("button", { name: "Fortsätt" }).click();

  // 7. Protokoll: skip. Fortsätt on the format saves the Veckomöte first (a format row and its
  // profile; slow under `next dev` in CI, up to ~15 s on a loaded runner), then the step.
  await expect(page.getByRole("heading", { name: "Era tidigare möten" })).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Hoppa över" }).click();

  // 8. Röster: skip
  await expect(page.getByRole("heading", { name: "Röster (valfritt)" })).toBeVisible();
  await page.getByRole("button", { name: "Hoppa över" }).click();

  // 9. Koppla din AI: skip
  await expect(page.getByRole("heading", { name: "Koppla din AI (valfritt)" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Koppla din AI" })).toHaveAttribute("href", "/installningar#ai");
  await page.getByRole("button", { name: "Hoppa över" }).click();

  // Klart
  await expect(page.getByRole("heading", { name: "Nu är ni redo" })).toBeVisible();
  await expect(page.getByText("Styrelsen: klart", { exact: true })).toBeAttached();
  await expect(page.getByText("Mötesmapp: hoppades över", { exact: true })).toBeAttached();
  await expect(page.getByText("Vad är ni?: klart", { exact: true })).toBeAttached();
  await expectAccessible(page);
  await page.getByRole("link", { name: "Till föreningen" }).click();

  await expect(page.getByRole("heading", { level: 1 })).toContainText(orgName);
  await expect(page.getByText("Du är admin")).toBeVisible();
  // The board person is on the förening's board list (Inställningar → Styrelsen och medlemmar).
  await page.getByRole("navigation", { name: "Föreningens vyer" }).getByRole("link", { name: "Inställningar" }).click();
  await page.getByRole("navigation", { name: "Inställningarnas delar" }).getByRole("link", { name: "Styrelsen och medlemmar" }).click();
  await expect(page.getByRole("list", { name: "Styrelsen" })).toContainText("Anna Berg");
  await expectAccessible(page);

  // Kom igång is done, so its card is gone; Föreningen offers it again as a checklist.
  await page.getByRole("navigation", { name: "Inställningarnas delar" }).getByRole("link", { name: "Föreningen" }).click();
  await page.getByRole("button", { name: "Visa Kom igång igen" }).click();
  await expect(page).toHaveURL(/\/kom-igang/);
  await expect(page.getByRole("heading", { name: "Nu är ni redo" })).toBeVisible();
});
