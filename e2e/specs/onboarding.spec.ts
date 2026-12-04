import { expect, expectAccessible, test } from "../fixtures";

// Landing → Logga in med Google → create a förening → Kom igång (some steps done, some skipped)
// → the förening page. A brand-new user each time (a user may create at most two föreningar).
// The short guide (walkthrough 2026-11-29; PR D retired "Mötesdokument": the notes live in Simon
// Says, Google is only the optional export): Namn och ikon → Styrelsen → Kalender → Era tidigare
// möten → Nu är ni redo. The creator is on the board by name from the start, and Klar ends the
// guide for good (kom-igang.spec.ts: företag, annat, old notes as files).

// The whole guide, step by step, each saved on the server: longer than one page's default.
test.describe.configure({ timeout: 180_000 });

test.use({ storageState: { cookies: [], origins: [] } });

test("a new user signs in, creates a förening and goes through Kom igång @phone", async ({ page, nextLogin, newEmail }) => {
  nextLogin.email = newEmail("ny");
  // The e2e sign-in has no Google name: the creator's board name is their address before @.
  const me = nextLogin.email.split("@")[0];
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

  // 1. Namn och ikon ("Vad är ni?" was the create form's question; never asked again).
  await expect(page.getByRole("heading", { name: "Välkommen! Hur ser ni ut?" })).toBeVisible();
  await expect(page.getByText("Steg 1 av 4")).toBeAttached();
  await expect(page.getByRole("heading", { name: "Vad är ni?" })).toHaveCount(0);
  await expect(page.getByLabel("Namn", { exact: true })).toHaveValue(orgName);
  await expectAccessible(page);
  await page.getByRole("button", { name: "Fortsätt" }).click();

  // 2. Styrelsen: the creator is there by name, linked (bug 1: never "Namn saknas"); add one person.
  await expect(page.getByRole("heading", { name: "Vilka är med?" })).toBeVisible();
  const board = page.getByRole("list", { name: "Medlemmar", exact: true });
  await expect(board).toContainText(me);
  await expect(board).not.toContainText("Namn saknas");
  await page.getByLabel("Namn", { exact: true }).fill("Anna Berg");
  await page.getByLabel("Roll").fill("Ordförande");
  await page.getByRole("button", { name: "Lägg till", exact: true }).click();
  await expect(board).toContainText("Anna Berg");
  await expectAccessible(page);
  await page.getByRole("button", { name: "Fortsätt" }).click();

  // 3. Kalender: one question, one line (Simon Says only reads), one button; skip (never pushed).
  await expect(page.getByRole("heading", { name: "Ska vi hålla koll på era möten?" })).toBeVisible();
  await expect(page.getByText(/Bara läsning/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Koppla Google-kalendern" })).toBeVisible();
  await page.getByRole("button", { name: "Hoppa över" }).click();

  // No Mötesdokument step (PR D): nothing about Google Drive in the guide.
  await expect(page.getByRole("heading", { name: "Var ska anteckningarna bo?" })).toHaveCount(0);

  // 4. Era tidigare möten (valfritt): files, not Google Drive; no cost while the beta is free; Klar ends the guide.
  await expect(page.getByRole("heading", { name: "Era tidigare möten (valfritt)" })).toBeVisible();
  await expect(page.getByText("Välj filer eller dra hit dem")).toBeVisible();
  await expect(page.getByText(/Se vad det kostar/)).toHaveCount(0);
  await page.getByRole("button", { name: "Klar", exact: true }).click();

  // Klart: what's set up; the format and the AI as quiet lines, not steps.
  await expect(page.getByRole("heading", { name: "Nu är ni redo" })).toBeVisible();
  await expect(page.getByText("Medlemmar: klart", { exact: true })).toBeAttached();
  await expect(page.getByText(/^Mötesdokument:/)).toHaveCount(0);
  await expect(page.getByText("Kalender: hoppades över", { exact: true })).toBeAttached();
  await expect(page.getByText("Era tidigare möten: hoppades över", { exact: true })).toBeAttached();
  await expect(page.getByText(/Protokollen skrivs som Veckomöte/)).toBeVisible();
  await expect(page.getByRole("link", { name: "Koppla din AI" })).toHaveAttribute("href", "/installningar#ai");
  await expectAccessible(page);
  await page.getByRole("link", { name: "Till organisationen" }).click();

  await expect(page.getByRole("heading", { level: 1 })).toContainText(orgName);
  await expect(page.getByText("Du är admin")).toBeVisible();
  // Klar finished the guide: no "Fortsätt konfigurera" right after "Nu är ni redo" (bug 3).
  await expect(page.getByRole("region", { name: /Fortsätt konfigurera|Kom igång/ })).toHaveCount(0);
  await expect(page).toHaveTitle("Organisation · Simon Says");
  // The board person is on the förening's board list (Inställningar → Medlemmar).
  await page.getByRole("navigation", { name: "Organisationens vyer" }).getByRole("link", { name: "Inställningar" }).click();
  await page.getByRole("navigation", { name: "Inställningarnas delar" }).getByRole("link", { name: "Medlemmar", exact: true }).click();
  await expect(page.getByRole("list", { name: "Medlemmar", exact: true })).toContainText("Anna Berg");
  await expectAccessible(page);

  // Möten: Veckomöte, set when the guide was finished (the old "Så brukar ni ha möten" step).
  await page.getByRole("navigation", { name: "Inställningarnas delar" }).getByRole("link", { name: "Möten" }).click();
  // In the format card (the Möten tab, kept mounted but hidden, also names it in its start card).
  await expect(page.locator('[aria-labelledby="format-title"]').getByText("Veckomöte").first()).toBeVisible();

  // Kom igång is done, so its card is gone; Föreningen offers it again as a checklist.
  await page.getByRole("navigation", { name: "Inställningarnas delar" }).getByRole("link", { name: "Organisationen", exact: true }).click();
  await page.getByRole("button", { name: "Visa Kom igång igen" }).click();
  await expect(page).toHaveURL(/\/kom-igang/);
});
