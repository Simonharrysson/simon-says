import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page, TestInfo } from "@playwright/test";
import { auditBorders, formatOffenders } from "../border-audit";
import { expect, expectAccessible, fake, test } from "../fixtures";

// Kom igång for every org (0073): a new Företag lands in the shared guide (Vad är ni? → Namn,
// logga och webbplats → Vilka jobbar här? → Kalender → Mötesdokument → Koppla din AI → Klart),
// skips and completes steps, leaves and comes back from "Fortsätt konfigurera (n av 6)", and ends
// on the company page with the card gone. A förening that says it is "Annat" gets the teamet
// wording, the tree step and no stadgar step (onboarding.spec.ts: the förening's own walk).
// Every step is screenshotted in light and dark (the test's output folder and `SHOTS_DIR` get the files) and audited
// for double borders.

/** Desktop runs at 1440 px, the phone project at 390 px (also a second browser from `signedIn`). */
async function sizeFor(page: Page, info: TestInfo) {
  await page.setViewportSize(info.project.name === "desktop" ? { width: 1440, height: 900 } : { width: 390, height: 844 });
}

/** The step in light and dark, attached to the report (and written to SHOTS_DIR), no double borders. */
async function shoot(page: Page, info: TestInfo, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    const body = await page.screenshot({ fullPage: true, animations: "disabled" });
    const file = `${name}-${scheme}-${width}.png`;
    await info.attach(file, { body, contentType: "image/png" });
    // Also as plain files: the test's output folder (CI's test-results artifact) and SHOTS_DIR.
    for (const dir of [info.outputPath("shots"), process.env.SHOTS_DIR].filter((d): d is string => Boolean(d))) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, file), body);
    }
  }
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
  expect(formatOffenders(name, await auditBorders(page)), "double borders").toEqual([]);
}

// The whole guide, step by step, each saved on the server: longer than one page's default.
test.describe.configure({ timeout: 180_000 });

const next = (page: Page) => page.getByRole("button", { name: "Fortsätt", exact: true }).click();
const skip = (page: Page) => page.getByRole("button", { name: "Hoppa över" }).click();

test("a new company goes through Kom igång: skip and complete steps, resume from the card, land on the company page @phone", async ({ page, db }, info) => {
  await sizeFor(page, info);
  const name = `Guidebolaget ${Date.now().toString(36)}`;
  await page.goto("/orgs");
  const create = page.getByRole("region", { name: "Skapa en organisation" });
  await create.getByText("Företag", { exact: true }).click();
  await create.getByLabel("Namn").fill(name);
  await create.getByRole("button", { name: "Skapa" }).click();

  // 1. Vad är ni? A company starts as Företag.
  await expect(page).toHaveURL(/\/orgs\/[0-9a-f-]{36}\/kom-igang$/, { timeout: 30_000 });
  const id = new URL(page.url()).pathname.split("/")[2];
  await expect(page.getByRole("heading", { name: "Vad är ni?", level: 1 })).toBeVisible();
  await expect(page.getByText("Steg 1 av 6")).toBeAttached();
  const kinds = page.getByRole("radiogroup", { name: "Vad är ni?" });
  await expect(kinds.getByRole("radio", { name: /Företag/ })).toHaveAttribute("aria-checked", "true");
  await expectAccessible(page);
  await shoot(page, info, "1-vad-ar-ni");
  await next(page);

  // 2. Namn, logga och webbplats: the name and the website, saved with Fortsätt.
  await expect(page.getByRole("heading", { name: "Välkommen! Hur ser ni ut?" })).toBeVisible();
  await expect(page.getByLabel("Namn", { exact: true })).toHaveValue(name);
  await page.getByLabel(/Webbplats/).fill("guidebolaget.example");
  await expectAccessible(page);
  await shoot(page, info, "2-namn");
  await next(page);

  // 3. Vilka jobbar här? A name, an e-mail and who they report to (the tree's own rules).
  await expect(page.getByRole("heading", { name: "Vilka jobbar här?" })).toBeVisible();
  await expect(page.getByText("Steg 3 av 6")).toBeAttached();
  const add = page.getByRole("region", { name: "Lägg till person" });
  await add.getByLabel("Namn", { exact: true }).fill("Moa Lind");
  await add.getByLabel("E-post (valfri)").fill(`moa.lind+${Date.now().toString(36)}@e2e.test`);
  const ceo = (await db.from("people").select("id").eq("org_id", id).not("member_user_id", "is", null).single()).data!.id as string;
  await add.getByLabel("Rapporterar till").selectOption(ceo);
  await add.getByRole("button", { name: "Lägg till" }).click();
  await expect(page.getByLabel("Moa Lind rapporterar till")).toHaveValue(ceo, { timeout: 15_000 });
  // Still the guide, still this step (the form's refresh keeps the wizard where it is).
  await expect(page.getByRole("heading", { name: "Vilka jobbar här?" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Öppna kartan" })).toHaveAttribute("href", `/orgs/${id}?flik=personer`);
  await expectAccessible(page);
  await shoot(page, info, "3-personer");
  await next(page);

  // 4. Kalender: why (customers from guests, the brief) and Koppla kalender. Leave for later here.
  await expect(page.getByRole("heading", { name: "Koppla din kalender" })).toBeVisible();
  await expect(page.getByText(/gästerna i ett möte i kalendern blir kunder/)).toBeVisible();
  await expect(page.getByText(/Inför ett kundmöte/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Koppla kalender" })).toBeVisible();
  await expectAccessible(page);
  await shoot(page, info, "4-kalender");
  await page.getByRole("link", { name: "Fortsätt senare" }).click();

  // The company page: "Fortsätt konfigurera (3 av 6)", admins only, back into the guide.
  await expect(page).toHaveURL(new RegExp(`/orgs/${id}$`));
  const card = page.getByRole("region", { name: /Fortsätt konfigurera/ });
  await expect(card.getByRole("heading", { name: "Fortsätt konfigurera (3 av 6)" })).toBeVisible();
  await expect(card.getByText("Nästa: Kalender")).toBeVisible();
  await shoot(page, info, "kort-foretag");
  await card.getByRole("link", { name: "Fortsätt" }).click();
  await expect(page.getByRole("heading", { name: "Koppla din kalender" })).toBeVisible();
  await skip(page);

  // 5. Mötesdokument: three tiles; a company's Docs stay in each starter's own Drive (no folder).
  await expect(page.getByRole("heading", { name: "Var ska mötesdokumenten ligga?" })).toBeVisible();
  const places = page.getByRole("radiogroup", { name: "Var mötesdokumenten ligger" });
  await expect(places.getByRole("radio", { name: /Google Drive/ })).toHaveAttribute("aria-checked", "true");
  await expect(places.getByRole("radio", { name: /OneDrive/ })).toHaveAttribute("aria-disabled", "true");
  await expect(places.getByRole("radio", { name: /Ladda upp/ })).toHaveAttribute("aria-checked", "false");
  await places.getByRole("radio", { name: /OneDrive/ }).click({ force: true });
  await expect(places.getByRole("radio", { name: /Google Drive/ })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByText("I er egen Google Drive")).toBeVisible();
  await expect(page.getByRole("button", { name: "Välj mapp i Google Drive" })).toHaveCount(0);
  await expectAccessible(page);
  await shoot(page, info, "5-dokument");
  await next(page);

  // 6. Koppla din AI (optional): a link to Konto's AI section.
  await expect(page.getByRole("heading", { name: "Koppla din AI (valfritt)" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Koppla din AI" })).toHaveAttribute("href", "/installningar#ai");
  await expectAccessible(page);
  await shoot(page, info, "6-ai");
  await skip(page);

  // Klart: what's set up, Starta första mötet and Prova ett testmöte.
  await expect(page.getByRole("heading", { name: "Nu är ni redo" })).toBeVisible();
  await expect(page.getByText("Vem rapporterar till vem: klart", { exact: true })).toBeAttached();
  await expect(page.getByText("Kalender: hoppades över", { exact: true })).toBeAttached();
  await expect(page.getByText("Namn, logga och webbplats: klart", { exact: true })).toBeAttached();
  await expect(page.getByRole("link", { name: "Starta första mötet" })).toHaveAttribute("href", `/meetings/ny/${id}`);
  await expect(page.getByRole("button", { name: "Prova ett testmöte" })).toBeVisible();
  await expectAccessible(page);
  await shoot(page, info, "7-klart");
  await page.getByRole("link", { name: "Till översikten" }).click();

  // Every step handled: the card is gone, and the progress was saved for this org.
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
  await expect(page.getByRole("region", { name: /Fortsätt konfigurera/ })).toHaveCount(0);
  const { data: row } = await db.from("org_onboarding").select("done, skipped, completed_at, preset").eq("org_id", id).single();
  expect(row).toMatchObject({ done: ["typ", "namn", "personer", "mapp"], skipped: ["kalender", "ai"], preset: "foretag" });
  expect(row!.completed_at).not.toBeNull();
  const { data: saved } = await db.from("orgs").select("website_url").eq("id", id).single();
  expect(saved?.website_url).toContain("guidebolaget.example");
});

test("a förening that is 'Annat': teamet wording, the tree step, the calendar connected from the guide, no stadgar step; Dölj hides the card @phone", async ({ seedOrg, db, newEmail, signedIn }, info) => {
  // A fresh admin: connecting the calendar stores a token for that account only.
  const admin = newEmail("annat-admin");
  const org = await seedOrg({ admin });
  await fake.calendar(admin, { id: admin, summary: "Min kalender", primary: true });
  const { page } = await signedIn(admin, `${org.url}/kom-igang`);
  await sizeFor(page, info);
  await expect(page.getByRole("heading", { name: "Vad är ni?", level: 1 })).toBeVisible();
  await expect(page.getByText("Steg 1 av 9")).toBeAttached();
  const kinds = page.getByRole("radiogroup", { name: "Vad är ni?" });
  await kinds.getByRole("radio", { name: /Förening/ }).focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(kinds.getByRole("radio", { name: /Annat/ })).toHaveAttribute("aria-checked", "true");
  await shoot(page, info, "forening-annat-1");
  await next(page);

  // The list follows the choice: 8 steps, teamet's words.
  await expect(page.getByRole("heading", { name: "Välkommen! Hur ser ni ut?" })).toBeVisible();
  await expect(page.getByText("Steg 2 av 8")).toBeAttached();
  await skip(page);
  await expect(page.getByRole("heading", { name: "Vilka är med i teamet?" })).toBeVisible();
  await skip(page);
  // The tree, off until they turn it on (Organisera i ett träd).
  await expect(page.getByRole("heading", { name: "Vilka jobbar här?" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Organisera i ett träd" })).toBeVisible();
  await expectAccessible(page);
  await shoot(page, info, "forening-annat-personer");
  await skip(page);
  // Koppla kalender: Google's consent (faked) comes back to this very step, connected.
  await expect(page.getByRole("heading", { name: "Koppla din kalender" })).toBeVisible();
  await page.getByRole("button", { name: "Koppla kalender" }).click();
  await expect(page).toHaveURL(/\/kom-igang\?kalender=ok/);
  await expect(page.getByRole("heading", { name: "Koppla din kalender" })).toBeVisible();
  await expect(page.getByText("Kalendern är kopplad.")).toBeVisible();
  await expect(page.getByText("Kopplad. Simon Says ser dina kommande möten.")).toBeVisible();
  await shoot(page, info, "forening-annat-kalender");
  await next(page);
  await expect(page.getByRole("heading", { name: "Var ska mötesdokumenten ligga?" })).toBeVisible();
  await expect(page.getByText(/Dela den med teamet/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Välj mapp i Google Drive" })).toBeVisible();
  await shoot(page, info, "forening-dokument");
  await skip(page);
  // No stadgar / old meeting notes step: straight to the voices.
  await expect(page.getByRole("heading", { name: "Röster (valfritt)" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Så brukar ni ha möten" })).toHaveCount(0);

  const { data: row } = await db.from("org_onboarding").select("preset, done").eq("org_id", org.id).single();
  expect(row?.preset).toBe("annat");
  expect(row?.done).toContain("kalender");
  const { data: o } = await db.from("orgs").select("kind").eq("id", org.id).single();
  expect(o?.kind).toBe("forening");

  // The förening page's card, in teamet's words; Dölj hides it for good.
  await page.goto(org.url);
  const card = page.getByRole("region", { name: /Fortsätt konfigurera/ });
  await expect(card.getByRole("heading", { name: "Fortsätt konfigurera (6 av 8)" })).toBeVisible();
  await card.getByRole("button", { name: "Dölj" }).click();
  await expect(page.getByRole("region", { name: /Fortsätt konfigurera/ })).toHaveCount(0);
});

test("Inställningar › Möten: the same three document tiles above the meeting folder @phone", async ({ page, seedOrg }, info) => {
  await sizeFor(page, info);
  const org = await seedOrg();
  await page.goto(`${org.url}?flik=installningar&del=moten`);
  const places = page.getByRole("radiogroup", { name: "Var mötesdokumenten ligger" });
  await expect(places.getByRole("radio", { name: /Google Drive/ })).toHaveAttribute("aria-checked", "true");
  await expect(places.getByRole("radio", { name: /OneDrive/ })).toHaveAttribute("aria-disabled", "true");
  await expect(places.getByRole("radio", { name: /Ladda upp/ })).toHaveAttribute("aria-checked", "false");
  await expect(page.getByRole("button", { name: "Välj mapp i Google Drive" })).toBeVisible();
  await expectAccessible(page);
  await shoot(page, info, "installningar-moten");
});
