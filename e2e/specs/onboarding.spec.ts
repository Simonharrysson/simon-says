import { expect, expectAccessible, test } from "../fixtures";

// Landing → Logga in med Google → create a förening → Kom igång (some steps done, some skipped)
// → the förening page. A brand-new user each time (a user may create at most two föreningar).
// The short guide (walkthrough 2026-11-29): Namn och ikon → Styrelsen → Kalender → Mötesdokument
// → Era tidigare möten → Nu är ni redo. The creator is on the board by name from the start, the
// documents need no folder, and Klar ends the guide for good (kom-igang.spec.ts: företag, annat,
// Ladda upp).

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
  await expect(page.getByText("Steg 1 av 5")).toBeAttached();
  await expect(page.getByRole("heading", { name: "Vad är ni?" })).toHaveCount(0);
  await expect(page.getByLabel("Föreningens namn")).toHaveValue(orgName);
  await expectAccessible(page);
  await page.getByRole("button", { name: "Fortsätt" }).click();

  // 2. Styrelsen: the creator is there by name, linked (bug 1: never "Namn saknas"); add one person.
  await expect(page.getByRole("heading", { name: "Vilka sitter i styrelsen?" })).toBeVisible();
  const board = page.getByRole("list", { name: "Styrelsen" });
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

  // 4. Mötesdokument: three tiles (Google Drive chosen; Ladda upp works, OneDrive coming). Nothing
  // to set up outside the app: automatic documents, a shared folder only if the board has one, all
  // behind "Hur funkar det?". Picking Google Drive is the step's moment: a check, one line, klart.
  await expect(page.getByRole("heading", { name: "Var ska anteckningarna bo?" })).toBeVisible();
  const places = page.getByRole("radiogroup", { name: "Var mötesdokumenten ligger" });
  await expect(places.getByRole("radio", { name: /Google Drive/ })).toHaveAttribute("aria-checked", "true");
  await expect(places.getByRole("radio", { name: /OneDrive/ })).toHaveAttribute("aria-disabled", "true");
  await expect(places.getByRole("radio", { name: /Ladda upp/ })).toHaveAttribute("aria-checked", "false");
  // The detail is one tap away, not a wall of text.
  await expect(page.getByText("Automatiskt i Google Drive")).toBeHidden();
  const how = page.getByRole("button", { name: "Hur funkar det?" });
  await expect(how).toHaveAttribute("aria-expanded", "false");
  await how.click();
  await expect(how).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByText("Automatiskt i Google Drive")).toBeVisible();
  await expect(page.getByText(/delas med föreningens medlemmar som får se mötet/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Välj en delad mapp" })).toBeVisible();
  await expect(page.getByText(/skapa en ny i Drive först/)).toHaveCount(0);
  await expectAccessible(page);
  // Not klart before it is chosen and saved.
  const rail = page.getByRole("list", { name: "Kom igång" });
  await expect(rail.getByText("Steg 4, Mötesdokument: nu", { exact: true })).toBeAttached();
  await places.getByRole("radio", { name: /Google Drive/ }).click();
  await expect(page.locator("[data-place-line]")).toHaveText("Klart. Varje möte får ett Google-dokument.");
  await expect(page.locator("[data-done-fill]")).toHaveCount(3);
  await expectAccessible(page);
  await page.getByRole("button", { name: "Fortsätt" }).click();

  // 5. Era tidigare möten (valfritt): no cost while the beta is free; Klar ends the guide.
  await expect(page.getByRole("heading", { name: "Era tidigare möten (valfritt)" })).toBeVisible();
  await expect(page.getByText("Se hur många möten det blir")).toBeVisible();
  await expect(page.getByText(/Se vad det kostar/)).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Välj gamla protokoll" })).toBeVisible();
  await page.getByRole("button", { name: "Klar", exact: true }).click();

  // Klart: what's set up; the format and the AI as quiet lines, not steps.
  await expect(page.getByRole("heading", { name: "Nu är ni redo" })).toBeVisible();
  await expect(page.getByText("Styrelsen: klart", { exact: true })).toBeAttached();
  await expect(page.getByText("Mötesdokument: klart", { exact: true })).toBeAttached();
  await expect(page.getByText("Kalender: hoppades över", { exact: true })).toBeAttached();
  await expect(page.getByText("Era tidigare möten: hoppades över", { exact: true })).toBeAttached();
  await expect(page.getByText(/Protokollen skrivs som Veckomöte/)).toBeVisible();
  await expect(page.getByRole("link", { name: "Koppla din AI" })).toHaveAttribute("href", "/installningar#ai");
  await expectAccessible(page);
  await page.getByRole("link", { name: "Till föreningen" }).click();

  await expect(page.getByRole("heading", { level: 1 })).toContainText(orgName);
  await expect(page.getByText("Du är admin")).toBeVisible();
  // Klar finished the guide: no "Fortsätt konfigurera" right after "Nu är ni redo" (bug 3).
  await expect(page.getByRole("region", { name: /Fortsätt konfigurera|Kom igång/ })).toHaveCount(0);
  await expect(page).toHaveTitle("Förening · Simon Says");
  // The board person is on the förening's board list (Inställningar → Styrelsen och medlemmar).
  await page.getByRole("navigation", { name: "Föreningens vyer" }).getByRole("link", { name: "Inställningar" }).click();
  await page.getByRole("navigation", { name: "Inställningarnas delar" }).getByRole("link", { name: "Styrelsen och medlemmar" }).click();
  await expect(page.getByRole("list", { name: "Styrelsen" })).toContainText("Anna Berg");
  await expectAccessible(page);

  // Möten: Veckomöte, set when the guide was finished (the old "Så brukar ni ha möten" step).
  await page.getByRole("navigation", { name: "Inställningarnas delar" }).getByRole("link", { name: "Möten" }).click();
  // In the format card (the Möten tab, kept mounted but hidden, also names it in its start card).
  await expect(page.locator('[aria-labelledby="format-title"]').getByText("Veckomöte").first()).toBeVisible();

  // Kom igång is done, so its card is gone; Föreningen offers it again as a checklist.
  await page.getByRole("navigation", { name: "Inställningarnas delar" }).getByRole("link", { name: "Föreningen" }).click();
  await page.getByRole("button", { name: "Visa Kom igång igen" }).click();
  await expect(page).toHaveURL(/\/kom-igang/);
});
