import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page, TestInfo } from "@playwright/test";
import { auditBorders, formatOffenders } from "../border-audit";
import { expect, expectAccessible, fake, test } from "../fixtures";

// Kom igång for every org (0073), short since the 2026-11-29 walkthrough: a new Företag lands in
// the guide (Namn, logga och webbplats → Vilka jobbar här? → Kalender → Mötesdokument → Klart; what
// it is was asked on the create form, Koppla din AI is a link on the end screen), skips and
// completes steps, leaves and comes back from "Fortsätt konfigurera (n av 4)", and ends on the
// company page with the card gone and its own words (tab title, Inställningar). A förening that
// chose "Annat" earlier keeps the teamet wording and the tree step; a förening in Ladda upp mode
// never reads about Google Drive (onboarding.spec.ts: the förening's own walk).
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

  // 1. Namn, ikon och webbplats: "Vad är ni?" was the create form's question, never asked again.
  await expect(page).toHaveURL(/\/orgs\/[0-9a-f-]{36}\/kom-igang$/, { timeout: 30_000 });
  const id = new URL(page.url()).pathname.split("/")[2];
  await expect(page.getByRole("heading", { name: "Välkommen! Hur ser ni ut?", level: 1 })).toBeVisible();
  await expect(page.getByText("Steg 1 av 4")).toBeAttached();
  await expect(page.getByRole("radiogroup", { name: "Vad är ni?" })).toHaveCount(0);
  await expect(page.getByText(/ändrar bara orden i guiden/)).toHaveCount(0);
  await expect(page.getByLabel("Namn", { exact: true })).toHaveValue(name);
  await page.getByLabel(/Webbplats/).fill("guidebolaget.example");
  await expectNoCutLabels(page);
  await expectAccessible(page);
  await shoot(page, info, "1-namn");
  await next(page);

  // 2. Vilka jobbar här? A name, an e-mail and who they report to (the tree's own rules).
  await expect(page.getByRole("heading", { name: "Vilka jobbar här?" })).toBeVisible();
  await expect(page.getByText("Steg 2 av 4")).toBeAttached();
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
  await shoot(page, info, "2-personer");
  await next(page);

  // 3. Kalender: why (customers from guests, the brief) and Koppla kalender. Leave for later here.
  await expect(page.getByRole("heading", { name: "Koppla din kalender" })).toBeVisible();
  await expect(page.getByText(/gästerna i ett möte i kalendern blir kunder/)).toBeVisible();
  await expect(page.getByText(/Inför ett kundmöte/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Koppla kalender" })).toBeVisible();
  await expectAccessible(page);
  await shoot(page, info, "3-kalender");
  await page.getByRole("link", { name: "Fortsätt senare" }).click();

  // The company page: "Fortsätt konfigurera (2 av 4)", admins only, back into the guide. The tab
  // says Företag, not Förening (bug 5).
  await expect(page).toHaveURL(new RegExp(`/orgs/${id}$`));
  await expect(page).toHaveTitle("Företag · Simon Says");
  const card = page.getByRole("region", { name: /Fortsätt konfigurera/ });
  await expect(card.getByRole("heading", { name: "Fortsätt konfigurera (2 av 4)" })).toBeVisible();
  await expect(card.getByText("Nästa: Kalender")).toBeVisible();
  await shoot(page, info, "kort-foretag");
  await card.getByRole("link", { name: "Fortsätt" }).click();
  await expect(page.getByRole("heading", { name: "Koppla din kalender" })).toBeVisible();
  // Fortsätt without connecting: recorded as skipped, never klart (bug 2).
  await next(page);

  // 4. Mötesdokument: three tiles; a company's Docs stay in each starter's own Drive (no folder).
  await expect(page.getByRole("heading", { name: "Var ska mötesdokumenten ligga?" })).toBeVisible();
  const places = page.getByRole("radiogroup", { name: "Var mötesdokumenten ligger" });
  await expect(places.getByRole("radio", { name: /Google Drive/ })).toHaveAttribute("aria-checked", "true");
  await expect(places.getByRole("radio", { name: /OneDrive/ })).toHaveAttribute("aria-disabled", "true");
  await expect(places.getByRole("radio", { name: /Ladda upp/ })).toHaveAttribute("aria-checked", "false");
  await places.getByRole("radio", { name: /OneDrive/ }).click({ force: true });
  await expect(places.getByRole("radio", { name: /Google Drive/ })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByText("Automatiskt i Google Drive")).toBeVisible();
  await expect(page.getByText(`Simon Says – ${name}`, { exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: "Välj en delad mapp" })).toHaveCount(0);
  await expectAccessible(page);
  await shoot(page, info, "4-dokument");
  // The last step: Klar finishes the guide.
  await page.getByRole("button", { name: "Klar", exact: true }).click();

  // Klart: what's set up, Starta första mötet, Prova ett testmöte, and the AI as a quiet link.
  await expect(page.getByRole("heading", { name: "Nu är ni redo" })).toBeVisible();
  await expect(page.getByText("Vem rapporterar till vem: klart", { exact: true })).toBeAttached();
  await expect(page.getByText("Kalender: hoppades över", { exact: true })).toBeAttached();
  await expect(page.getByText("Namn, ikon och webbplats: klart", { exact: true })).toBeAttached();
  await expect(page.getByText("Mötesdokument: klart", { exact: true })).toBeAttached();
  await expect(page.getByRole("link", { name: "Starta första mötet" })).toHaveAttribute("href", `/meetings/ny/${id}`);
  await expect(page.getByRole("button", { name: "Prova ett testmöte" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Koppla din AI" })).toHaveAttribute("href", "/installningar#ai");
  await expectAccessible(page);
  await shoot(page, info, "5-klart");
  await page.getByRole("link", { name: "Till översikten" }).click();

  // Finished: the card is gone, and the progress was saved for this org.
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
  await expect(page.getByRole("region", { name: /Fortsätt konfigurera/ })).toHaveCount(0);
  const { data: row } = await db.from("org_onboarding").select("done, skipped, completed_at").eq("org_id", id).single();
  expect(row).toMatchObject({ done: ["namn", "personer", "mapp"], skipped: ["kalender"] });
  expect(row!.completed_at).not.toBeNull();
  const { data: saved } = await db.from("orgs").select("website_url").eq("id", id).single();
  expect(saved?.website_url).toContain("guidebolaget.example");

  // Inställningar in the company's own words (bug 5): never "Föreningens …".
  await page.goto(`/orgs/${id}?flik=installningar`);
  await expect(page.getByRole("navigation", { name: "Företagets vyer" })).toBeVisible();
  await expect(page.getByLabel("Företagets namn")).toHaveValue(name);
  await expect(page.getByLabel("Föreningens namn")).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Inställningarnas delar" }).getByRole("link", { name: "Företaget" })).toBeVisible();
  await expect(page).toHaveTitle("Företag · Simon Says");
});

test("a förening that chose 'Annat' earlier: teamet wording, the tree step, the calendar connected from the guide; Dölj hides the card @phone", async ({ seedOrg, db, newEmail, signedIn }, info) => {
  // A fresh admin: connecting the calendar stores a token for that account only.
  const admin = newEmail("annat-admin");
  const org = await seedOrg({ admin });
  // Chosen in the old "Vad är ni?" step (0073): the guide keeps honouring it.
  await db.from("org_onboarding").update({ preset: "annat" }).eq("org_id", org.id);
  await fake.calendar(admin, { id: admin, summary: "Min kalender", primary: true });
  const { page } = await signedIn(admin, `${org.url}/kom-igang`);
  await sizeFor(page, info);
  await expect(page.getByRole("heading", { name: "Välkommen! Hur ser ni ut?", level: 1 })).toBeVisible();
  await expect(page.getByText("Steg 1 av 5")).toBeAttached();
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
  // Mötesdokument: automatic by default, a shared folder as the quiet second choice.
  await expect(page.getByRole("heading", { name: "Var ska mötesdokumenten ligga?" })).toBeVisible();
  await expect(page.getByText("Automatiskt i Google Drive")).toBeVisible();
  await expect(page.getByText(/delas med dem som får se mötet/)).toBeVisible();
  await expect(page.getByText("Har ni redan en delad mapp?")).toBeVisible();
  await expect(page.getByRole("button", { name: "Välj en delad mapp" })).toBeVisible();
  await expectNoCutLabels(page);
  await shoot(page, info, "forening-dokument");
  // No old meeting notes, format, voices or AI step: this is the last one.
  await expect(page.getByRole("button", { name: "Klar", exact: true })).toBeVisible();

  const { data: row } = await db.from("org_onboarding").select("preset, done").eq("org_id", org.id).single();
  expect(row?.preset).toBe("annat");
  expect(row?.done).toContain("kalender");
  const { data: o } = await db.from("orgs").select("kind").eq("id", org.id).single();
  expect(o?.kind).toBe("forening");

  // The förening page's card, in teamet's words; Dölj hides it for good.
  await page.goto(org.url);
  const card = page.getByRole("region", { name: /Fortsätt konfigurera/ });
  await expect(card.getByRole("heading", { name: "Fortsätt konfigurera (4 av 5)" })).toBeVisible();
  await card.getByRole("button", { name: "Dölj" }).click();
  await expect(page.getByRole("region", { name: /Fortsätt konfigurera/ })).toHaveCount(0);
});

test("Ladda upp in the guide: no Google Drive anywhere, old notes as files in one place, Starta första mötet @phone", async ({ page, seedOrg, db }, info) => {
  await sizeFor(page, info);
  const org = await seedOrg();
  await page.goto(`${org.url}/kom-igang?steg=mapp`);
  await expect(page.getByRole("heading", { name: "Var ska mötesdokumenten ligga?" })).toBeVisible();
  // The heading's lead never names Google, whichever tile is chosen (bug 4).
  await expect(page.getByText(/Google-dokument/)).toHaveCount(0);
  const places = page.getByRole("radiogroup", { name: "Var mötesdokumenten ligger" });
  await expect(async () => {
    await places.getByRole("radio", { name: /Ladda upp/ }).click({ timeout: 2000 });
    await expect(places.getByRole("radio", { name: /Ladda upp/ })).toHaveAttribute("aria-checked", "true", { timeout: 2000 });
  }).toPass({ timeout: 30_000 });
  await expect.poll(async () => (await db.from("orgs").select("doc_mode").eq("id", org.id).single()).data?.doc_mode).toBe("simon_says");
  await expect(page.getByText(/Inget Google-konto behövs/)).toBeVisible();
  // Old notes are offered once, in the next step: not here.
  await expect(page.getByRole("button", { name: /gamla protokoll/ })).toHaveCount(0);
  await expectAccessible(page);
  await shoot(page, info, "upload-dokument");
  await next(page);

  // Era tidigare möten: files, not Google Drive (bug 4); no cost talk while the beta is free (D).
  await expect(page.getByRole("heading", { name: "Era tidigare möten (valfritt)" })).toBeVisible();
  await expect(page.getByText(/Ladda upp era gamla protokoll som PDF, Word eller text/)).toBeVisible();
  await expect(page.getByText(/Google Drive/)).toHaveCount(0);
  await expect(page.getByText(/kostar/)).toHaveCount(0);
  await expect(page.getByText("Välj filer eller dra hit dem")).toBeVisible();
  await expectAccessible(page);
  await shoot(page, info, "upload-protokoll");
  await page.getByRole("button", { name: "Klar", exact: true }).click();

  // Klart: started, not prepared (Förbered möte needs Google Drive); no format line.
  await expect(page.getByRole("heading", { name: "Nu är ni redo" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Starta första mötet" })).toHaveAttribute("href", `/meetings/ny/${org.id}`);
  await expect(page.getByRole("link", { name: /Förbered/ })).toHaveCount(0);
  await expect(page.getByText(/Protokollen skrivs som/)).toHaveCount(0);
  await shoot(page, info, "upload-klart");
  await page.getByRole("link", { name: "Till föreningen" }).click();

  // The förening page: no card after Klar (bug 3); Möten's empty state promises no Google Doc (bug 4).
  await expect(page.getByRole("heading", { name: org.name, level: 1 })).toBeVisible();
  await expect(page.getByRole("region", { name: /Fortsätt konfigurera|Kom igång/ })).toHaveCount(0);
  await expect(page.getByText("Tryck Starta möte när ni ses, så hamnar anteckningarna här.")).toBeVisible();
  await expect(page.getByText(/hamnar anteckningarna här och i ett Google-dokument/)).toHaveCount(0);
  await expect(page).toHaveTitle("Förening · Simon Says");
});

test("Inställningar › Möten: the same three document tiles, automatic documents by default, a shared folder as the second choice @phone", async ({ page, seedOrg }, info) => {
  await sizeFor(page, info);
  const org = await seedOrg();
  await page.goto(`${org.url}?flik=installningar&del=moten`);
  const places = page.getByRole("radiogroup", { name: "Var mötesdokumenten ligger" });
  await expect(places.getByRole("radio", { name: /Google Drive/ })).toHaveAttribute("aria-checked", "true");
  await expect(places.getByRole("radio", { name: /OneDrive/ })).toHaveAttribute("aria-disabled", "true");
  await expect(places.getByRole("radio", { name: /Ladda upp/ })).toHaveAttribute("aria-checked", "false");
  await expect(page.getByText("Automatiskt i Google Drive")).toBeVisible();
  await expect(page.getByText(/delas med föreningens medlemmar som får se mötet/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Välj en delad mapp" })).toBeVisible();
  await expectAccessible(page);
  await shoot(page, info, "installningar-moten");
});

/** The progress rail's step names are whole (never "Mötesa…"): each fits its column. */
async function expectNoCutLabels(page: Page) {
  const rail = page.getByRole("list", { name: "Kom igång" });
  await expect(rail).toBeVisible();
  const cut = await rail.locator("li").evaluateAll((items) =>
    items.flatMap((li) => {
      const label = li.querySelector("span:not(.sr-only):not([aria-hidden])") as HTMLElement | null;
      if (!label) return [];
      const style = getComputedStyle(label);
      const hidden = style.display === "none" || style.visibility === "hidden" || label.offsetWidth === 0;
      return hidden || label.scrollWidth > label.clientWidth + 1 || style.textOverflow === "ellipsis" ? [label.textContent ?? "?"] : [];
    }),
  );
  expect(cut, "cut or hidden step names").toEqual([]);
}
