import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page, TestInfo } from "@playwright/test";
import { auditBorders, formatOffenders } from "../border-audit";
import { chooseCompany, expect, expectAccessible, fake, test } from "../fixtures";

// Kom igång for every org (0073), short since the 2026-11-29 walkthrough: a new Företag lands in
// the guide (Namn, logga och webbplats → Vilka jobbar här? → Kalender → Klart; what it is is
// a setting under Fler funktioner, 0100, Koppla din AI is a link on the end screen; PR D retired Mötesdokument:
// the notes live in Simon Says), skips and completes steps, leaves and comes back from "Fortsätt
// konfigurera (n av 3)", and ends on the company page with the card gone and its own words (tab
// title, Inställningar). The company is chosen under Inställningar › Fler funktioner (0100). A förening that chose "Annat" earlier keeps the teamet wording and the
// tree step; no org reads about Google Drive in the guide (onboarding.spec.ts: the förening's walk).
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

/**
 * A moment's animation as a strip of frames (the PR's before/after evidence): every running
 * animation is paused and sought to the same times, so each frame is exact, not a timing guess.
 * Written next to the screenshots; the animations then finish.
 */
async function frames(page: Page, info: TestInfo, name: string) {
  const width = page.viewportSize()?.width ?? 0;
  if (info.project.name !== "desktop") return;
  for (const ms of [0, 120, 200, 280, 360, 440, 520, 700]) {
    await page.evaluate((t) => document.getAnimations().forEach((a) => (a.pause(), (a.currentTime = t))), ms);
    const body = await page.locator("main").screenshot();
    for (const dir of [info.outputPath("shots"), process.env.SHOTS_DIR].filter((d): d is string => Boolean(d))) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${name}-${String(ms).padStart(3, "0")}ms-${width}.png`), body);
    }
  }
  await page.evaluate(() => document.getAnimations().forEach((a) => (a.effect?.getComputedTiming().iterations === Infinity ? a.play() : a.finish())));
}

/**
 * The moment moves nothing (CLS 0): with every animation held at its first frame and then at its
 * end, the footer's main button (Fortsätt, or Klar on the last step) is in the same place.
 */
async function expectFooterStill(page: Page, name: "Fortsätt" | "Klar") {
  const fortsatt = page.getByRole("button", { name, exact: true });
  const at = async (end: boolean) => {
    await page.evaluate((e) => document.getAnimations().forEach((a) => (a.pause(), (a.currentTime = e ? (a.effect?.getComputedTiming().endTime as number) || 0 : 0))), end);
    return fortsatt.boundingBox();
  };
  const start = await at(false);
  expect(await at(true)).toEqual(start);
  await page.evaluate(() => document.getAnimations().forEach((a) => (a.effect?.getComputedTiming().iterations === Infinity ? a.play() : a.finish())));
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
  await create.getByLabel("Namn").fill(name);
  await create.getByRole("button", { name: "Skapa" }).click();
  await expect(page).toHaveURL(/\/orgs\/[0-9a-f-]{36}\/kom-igang$/, { timeout: 30_000 });
  const id = new URL(page.url()).pathname.split("/")[2];
  // Who sees what is a setting (0100), not a question on the create form: the company's choice.
  await chooseCompany(page, db, id);
  await page.goto(`/orgs/${id}/kom-igang`);

  // 1. Namn och ikon: the website field shown, the rest of Om oss behind a collapsed disclosure (as for every org). "Vad är ni?" is never asked.
  await expect(page.getByRole("heading", { name: "Välkommen! Hur ser ni ut?", level: 1 })).toBeVisible();
  await expect(page.getByText("Steg 1 av 3")).toBeAttached();
  await expect(page.getByRole("radiogroup", { name: "Vad är ni?" })).toHaveCount(0);
  await expect(page.getByText(/ändrar bara orden i guiden/)).toHaveCount(0);
  await expect(page.getByLabel("Namn", { exact: true })).toHaveValue(name);
  // Om oss and the other links stay collapsed until opened; the website is the one shown.
  await expect(page.getByRole("button", { name: /Om organisationen och fler länkar/ })).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByLabel("Om oss")).toBeHidden();
  await page.getByLabel(/Webbplats/).fill("guidebolaget.example");
  await expectNoCutLabels(page);
  await expectAccessible(page);
  await shoot(page, info, "1-namn");
  await next(page);

  // 2. Vilka jobbar här? A name, an e-mail and who they report to (the tree's own rules).
  await expect(page.getByRole("heading", { name: "Vilka jobbar här?" })).toBeVisible();
  await expect(page.getByText("Steg 2 av 3")).toBeAttached();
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

  // 3. Kalender: one question about your own calendar (a company's is each person's own), Simon
  // Says only reads, and one button. Never a word about customers (PR E). Leave for later here.
  await expect(page.getByRole("heading", { name: "Ska vi hålla koll på dina möten?" })).toBeVisible();
  await expect(page.getByText(/Bara läsning/)).toBeVisible();
  await expect(page.getByText(/kunder/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Koppla Google-kalendern" })).toBeVisible();
  await expectAccessible(page);
  await shoot(page, info, "3-kalender");
  await page.getByRole("link", { name: "Fortsätt senare" }).click();

  // The company page: "Fortsätt konfigurera (2 av 3)", admins only, back into the guide. The tab
  // says Organisation, one word for every kind (PR E).
  await expect(page).toHaveURL(new RegExp(`/orgs/${id}$`));
  await expect(page).toHaveTitle("Organisation · Simon Says");
  const card = page.getByRole("region", { name: /Fortsätt konfigurera/ });
  await expect(card.getByRole("heading", { name: "Fortsätt konfigurera (2 av 3)" })).toBeVisible();
  await expect(card.getByText("Nästa: Kalender")).toBeVisible();
  await shoot(page, info, "kort-foretag");
  await card.getByRole("link", { name: "Fortsätt" }).click();
  await expect(page.getByRole("heading", { name: "Ska vi hålla koll på dina möten?" })).toBeVisible();
  // No Mötesdokument step (PR D): Kalender is the last one. Klar without connecting: recorded as
  // skipped, never klart (bug 2), and the guide is finished.
  await expect(page.getByRole("heading", { name: "Var ska anteckningarna bo?" })).toHaveCount(0);
  await page.getByRole("button", { name: "Klar", exact: true }).click();

  // Klart: what's set up, Starta första mötet, Prova ett testmöte, and the AI as a quiet link.
  await expect(page.getByRole("heading", { name: "Nu är ni redo" })).toBeVisible();
  await expect(page.getByText("Vem rapporterar till vem: klart", { exact: true })).toBeAttached();
  await expect(page.getByText("Kalender: hoppades över", { exact: true })).toBeAttached();
  await expect(page.getByText("Namn och ikon: klart", { exact: true })).toBeAttached();
  await expect(page.getByText(/^Mötesdokument:/)).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Starta första mötet" })).toHaveAttribute("href", `/meetings/ny/${id}`);
  await expect(page.getByRole("button", { name: "Prova ett testmöte" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Koppla din AI" })).toHaveAttribute("href", "/installningar#ai");
  await expectAccessible(page);
  await shoot(page, info, "5-klart");
  await page.getByRole("link", { name: "Till organisationen" }).click();

  // Finished: the card is gone, and the progress was saved for this org.
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
  await expect(page.getByRole("region", { name: /Fortsätt konfigurera/ })).toHaveCount(0);
  const { data: row } = await db.from("org_onboarding").select("done, skipped, completed_at").eq("org_id", id).single();
  expect(row).toMatchObject({ done: ["namn", "personer"], skipped: ["kalender"] });
  expect(row!.completed_at).not.toBeNull();
  const { data: saved } = await db.from("orgs").select("website_url").eq("id", id).single();
  expect(saved?.website_url).toContain("guidebolaget.example");

  // Inställningar in the one set of words (PR E): never "Föreningens …" or "Företagets …".
  await page.goto(`/orgs/${id}?flik=installningar`);
  await expect(page.getByRole("navigation", { name: "Organisationens vyer" })).toBeVisible();
  // Fler funktioner was left open (chosen there above, remembered): its people form has a Namn too.
  await expect(page.getByRole("region", { name: "Namn, ikon och om oss" }).getByLabel("Namn", { exact: true })).toHaveValue(name);
  await expect(page.getByLabel(/Föreningens namn|Företagets namn/)).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Inställningarnas delar" }).getByRole("link", { name: "Organisationen", exact: true })).toBeVisible();
  await expect(page).toHaveTitle("Organisation · Simon Says");
});

test("a förening that chose 'Annat' earlier: teamet wording, the tree step, the calendar connected from the guide; Dölj hides the card @phone", async ({ seedOrg, db, newEmail, signedIn }, info) => {
  // A fresh admin: connecting the calendar stores a token for that account only.
  const admin = newEmail("annat-admin");
  const org = await seedOrg({ admin });
  // Chosen in the old "Vad är ni?" step (0073): the guide keeps honouring it.
  await db.from("org_onboarding").update({ preset: "annat" }).eq("org_id", org.id);
  // The förening's chosen shared calendar (the only one Simon Says reads for it): three meetings in
  // the coming week (relative to now, so the test never depends on the weekday) and one further out
  // that is not counted. The admin's own calendar is busier and must never be counted.
  const at = (days: number) => ({ start: new Date(Date.now() + days * 86_400_000).toISOString(), end: new Date(Date.now() + days * 86_400_000 + 3_600_000).toISOString() });
  const shared = `e2e-${Date.now().toString(36)}@group.calendar.google.com`;
  await fake.calendar(admin, { id: admin, summary: "Min kalender", primary: true }, [1, 2, 3, 4, 5, 6].map((d) => ({ id: `e2e-privat-${d}`, summary: "Privat", ...at(d) })));
  await fake.calendar(admin, { id: shared, summary: "Föreningens möten" }, [
    { id: "e2e-vecka-1", summary: "Styrelsemöte", ...at(1) },
    { id: "e2e-vecka-2", summary: "Planering", ...at(3) },
    { id: "e2e-vecka-3", summary: "Fika med kassören", ...at(5) },
    { id: "e2e-senare", summary: "Årsmöte", ...at(20) },
  ]);
  await db.from("orgs").update({ calendar_id: shared, calendar_name: "Föreningens möten" }).eq("id", org.id);
  const { page } = await signedIn(admin, `${org.url}/kom-igang`);
  await sizeFor(page, info);
  await expect(page.getByRole("heading", { name: "Välkommen! Hur ser ni ut?", level: 1 })).toBeVisible();
  await expect(page.getByText("Steg 1 av 4")).toBeAttached();
  await skip(page);
  await expect(page.getByRole("heading", { name: "Vilka är med?" })).toBeVisible();
  await skip(page);
  // The tree, off until they turn it on: in one place, Fler funktioner › Vem ser vilka möten? (0100).
  await expect(page.getByRole("heading", { name: "Vilka jobbar här?" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Fler funktioner › Vem ser vilka möten?" })).toHaveAttribute("href", `${org.url}?flik=installningar&del=funktioner`);
  await expect(page.getByRole("button", { name: "Organisera i ett träd" })).toHaveCount(0);
  await expectAccessible(page);
  await shoot(page, info, "forening-annat-personer");
  await skip(page);
  // Koppla Google-kalendern: Google's consent (faked) comes back to this very step, connected. The
  // button morphs into a check, the line says what we see (the real count), and the step's part of
  // the rail is done at once (the server checked the connection), without waiting for Fortsätt.
  await expect(page.getByRole("heading", { name: "Ska vi hålla koll på era möten?" })).toBeVisible();
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.getByRole("button", { name: "Koppla Google-kalendern" }).click();
  await expect(page.getByRole("heading", { name: "Ska vi hålla koll på era möten?" })).toBeVisible();
  const moment = page.locator("[data-week-line]");
  await expect(moment).toHaveText("Klart! Vi ser 3 möten den närmaste veckan.");
  await expect(page.locator("[data-morph]")).toHaveCount(1);
  await frames(page, info, "kalender-moment");
  await expect(page.getByRole("button", { name: "Koppla Google-kalendern" })).toHaveCount(0);
  // Announced once to screen readers (a polite live region, filled after the page is there).
  await expect(page.locator("[aria-live=polite]").filter({ hasText: "Klart! Vi ser 3 möten den närmaste veckan." })).toHaveCount(1);
  // The result leaves the URL (a reload is calm), and the rail's part is done.
  await expect(page).not.toHaveURL(/kalender=ok/);
  const rail = page.getByRole("list", { name: "Kom igång" });
  await expect(rail.locator("li").nth(3).locator("[data-done-fill]")).toHaveCount(1);
  await expect.poll(async () => (await db.from("org_onboarding").select("done").eq("org_id", org.id).single()).data?.done).toContain("kalender");
  // Nothing moved while the moment played (CLS 0). Kalender is the guide's last step since PR D
  // retired Mötesdokument, so its footer says Klar.
  await expectFooterStill(page, "Klar");
  await expectAccessible(page);
  await shoot(page, info, "forening-annat-kalender");
  // Still gone once the step is saved and the router has the refreshed page (it used to write the
  // address it loaded with back).
  await expect(page).not.toHaveURL(/kalender=ok/);

  // Arriving connected (a reload): the done state, calmly, with no celebration replayed.
  await page.reload();
  await expect(moment).toHaveText("Kalendern är kopplad. Vi ser 3 möten den närmaste veckan.");
  await expect(page.locator("[data-morph]")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Koppla Google-kalendern" })).toHaveCount(0);
  // No Mötesdokument step (PR D), no old meeting notes, format, voices or AI step: Kalender is the last one.
  await expect(page.getByRole("button", { name: "Klar", exact: true })).toBeVisible();
  await expectNoCutLabels(page);

  const { data: row } = await db.from("org_onboarding").select("preset, done").eq("org_id", org.id).single();
  expect(row?.preset).toBe("annat");
  expect(row?.done).toContain("kalender");
  const { data: o } = await db.from("orgs").select("kind").eq("id", org.id).single();
  expect(o?.kind).toBe("forening");

  // The förening page's card, in teamet's words; Dölj hides it for good. Every step is handled now
  // (the card would be gone), so one is left open again to bring it back.
  // Every step handled finishes the guide (markStep sets completed_at): reopening one clears it too.
  expect((await db.from("org_onboarding").select("completed_at").eq("org_id", org.id).single()).data?.completed_at).toBeTruthy();
  await db.from("org_onboarding").update({ skipped: ["namn", "styrelsen"], completed_at: null }).eq("org_id", org.id);
  await page.goto(org.url);
  const card = page.getByRole("region", { name: /Fortsätt konfigurera/ });
  await expect(card.getByRole("heading", { name: "Fortsätt konfigurera (3 av 4)" })).toBeVisible();
  await card.getByRole("button", { name: "Dölj" }).click();
  await expect(page.getByRole("region", { name: /Fortsätt konfigurera/ })).toHaveCount(0);
});

test("a fresh förening's guide stays minimal: name, people, calendar, then Starta första mötet; no Google Drive anywhere @phone", async ({ page, seedOrg }, info) => {
  await sizeFor(page, info);
  const org = await seedOrg();
  // An old link to the retired old-notes step lands on the guide's own steps (three of them).
  await page.goto(`${org.url}/kom-igang?steg=protokoll`);
  await expect(page.getByText("Steg 1 av 3")).toBeAttached();
  // Nothing advanced pushed: no old notes, no tree, no stadgar, no Google Drive or Doc.
  await expect(page.getByRole("heading", { name: "Era tidigare möten (valfritt)" })).toHaveCount(0);
  await expect(page.getByText(/Google Drive/)).toHaveCount(0);
  await expect(page.getByText(/i ett Google-dokument/)).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Var ska anteckningarna bo?" })).toHaveCount(0);
  await expectAccessible(page);
  await shoot(page, info, "forening-steg-1");
  // Name → people → calendar, each skipped: the calendar is the last step, then Klart.
  await skip(page);
  await expect(page.getByRole("heading", { name: "Vilka är med?" })).toBeVisible();
  await skip(page);
  await expect(page.getByRole("heading", { name: "Ska vi hålla koll på era möten?" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Klar", exact: true })).toBeVisible();
  await skip(page);

  // Klart: started, never prepared (Förbered möte wrote an agenda Doc).
  await expect(page.getByRole("heading", { name: "Nu är ni redo" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Starta första mötet" })).toHaveAttribute("href", `/meetings/ny/${org.id}`);
  await expect(page.getByRole("link", { name: /Förbered/ })).toHaveCount(0);
  await expect(page.getByText(/^Mötesdokument:/)).toHaveCount(0);
  await expect(page.getByText(/^Era tidigare möten:/)).toHaveCount(0);
  await expect(page.getByText(/Protokollen skrivs som/)).toHaveCount(0);
  await shoot(page, info, "forening-klart");
  await page.getByRole("link", { name: "Till organisationen" }).click();

  // The förening page: no card after Klar (bug 3); Möten's empty state promises no Google Doc (bug 4).
  await expect(page.getByRole("heading", { name: org.name, level: 1 })).toBeVisible();
  await expect(page.getByRole("region", { name: /Fortsätt konfigurera|Kom igång/ })).toHaveCount(0);
  await expect(page.getByText("Tryck Starta möte när ni ses.", { exact: true })).toBeVisible();
  await expect(page.getByText(/i ett Google-dokument/)).toHaveCount(0);
  await expect(page).toHaveTitle("Organisation · Simon Says");
});

test("Inställningar › Möten: no document tiles; Google only as Spara i Google Docs, off, its folder shown once on @phone", async ({ page, seedOrg, db }, info) => {
  await sizeFor(page, info);
  const org = await seedOrg();
  await page.goto(`${org.url}?flik=installningar&del=moten`);
  await expect(page.getByRole("radiogroup", { name: "Var mötesdokumenten ligger" })).toHaveCount(0);
  await expect(page.getByRole("switch", { name: "Spara i Google Docs" })).toHaveAttribute("aria-checked", "false");
  await expect(page.getByRole("button", { name: "Välj en delad mapp" })).toHaveCount(0);
  await expectAccessible(page);
  await shoot(page, info, "installningar-moten");
  // On: the meeting folder to save into, in the förening's own account. Without one yet, the card
  // asks for that account first; the admin's own Drive is never offered (the export can't use it).
  await db.from("orgs").update({ google_export: true }).eq("id", org.id);
  await page.reload();
  await expect(page.getByRole("switch", { name: "Spara i Google Docs" })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("heading", { name: "Mötesdokument", exact: true })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Koppla Google-konto" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Välj en delad mapp" })).toHaveCount(0);
  await expectAccessible(page);
  await shoot(page, info, "installningar-moten-export");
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
