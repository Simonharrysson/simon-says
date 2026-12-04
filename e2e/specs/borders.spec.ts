import type { Locator, Page, TestInfo } from "@playwright/test";
import { auditBorders, formatOffenders } from "../border-audit";
import { ensureUser, expect, seedMeeting, test } from "../fixtures";

// No double borders (docs/ui.md): inside a card, never a second full frame, and no two lines
// whose edges touch. Every main page at 1440 and 390 px is audited in the DOM (e2e/border-audit.ts);
// an offender fails the test with its text, so the fix is easy to find.

/** Desktop runs at 1440 px; the phone project is already 390 px. */
async function sizeFor(page: Page, info: TestInfo) {
  if (info.project.name === "desktop") await page.setViewportSize({ width: 1440, height: 900 });
}

/** Open `path`, wait for its real content (`ready`, a heading or landmark of that page), audit it;
 * collects offenders instead of failing at the first page. */
async function visit(page: Page, path: string, offenders: string[], ready: (page: Page) => Locator) {
  await page.goto(path);
  await expect(ready(page)).toBeVisible();
  const found = await auditBorders(page);
  offenders.push(...formatOffenders(path, found));
  await test.info().attach(path, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
}

/** Konto: every collapsible section opened (each header is a button with aria-expanded). */
async function openAllAccountSections(page: Page) {
  const closed = page.locator('[data-section-trigger][aria-expanded="false"]');
  // One at a time: each click changes which ones match.
  for (let n = await closed.count(); n > 0; n--) await closed.first().click();
  await expect(closed).toHaveCount(0);
}

test("no double borders: Hem, Organisationer, a förening's tabs, a meeting's page, every settings section, Konto, the start screen @phone", async ({ page, seedOrg, db }, info) => {
  // Seven settings sections now (Funktioner, 0072): more pages than the default 90 s covers on a phone.
  test.setTimeout(150_000);
  await sizeFor(page, info);
  const org = await seedOrg({ people: [{ name: "Emma Bertmar", email: "emma.bertmar@e2e.test" }, "Erik Lund"] });
  const meeting = await seedMeeting(db, org, { items: [{ section: "action", text: "Boka lokal till årsmötet", owner: "Erik Lund" }, { section: "decision", text: "Årsmötet hålls i mars" }] });
  const offenders: string[] = [];

  await visit(page, "/hem", offenders, (p) => p.getByRole("heading", { name: "Hem", level: 1 }));
  await visit(page, "/orgs", offenders, (p) => p.getByRole("heading", { name: "Organisationer", level: 1 }));
  // The tab (or section) marked current: that view's content is the one on screen.
  const tab = (name: string) => (p: Page) => p.getByRole("navigation", { name: "Organisationens vyer" }).getByRole("link", { name, exact: true }).and(p.locator('[aria-current="page"]'));
  await visit(page, org.url, offenders, tab("Möten"));
  // A meeting's page: the recap, decisions and tasks.
  await visit(page, `${org.url}/mote/${meeting.id}`, offenders, (p) => p.getByRole("heading", { name: "Protokoll", exact: true }));
  // Förbered möte (0096): the agenda card, its rows, last meeting's open task under Från förra veckan.
  await visit(page, `${org.url}/forbered`, offenders, (p) => p.getByRole("list", { name: "Dagordning" }));
  const sections: Record<string, (p: Page) => Locator> = {
    foreningen: (p) => p.getByRole("heading", { name: "Namn, ikon och om oss", exact: true }),
    styrelsen: (p) => p.getByRole("list", { name: "Medlemmar", exact: true }),
    moten: (p) => p.getByRole("heading", { name: "Röster", exact: true }),
    "efter-motet": (p) => p.getByRole("group", { name: "Sammanfattning efter mötet" }),
    // Fler funktioner (closed by default): `del=funktioner` opens it.
    funktioner: (p) => p.getByRole("heading", { name: "Åtkomst och stadgar", exact: true }),
    radera: (p) => p.getByRole("heading", { name: "Radera organisationen" }),
  };
  for (const [del, ready] of Object.entries(sections)) {
    await visit(page, `${org.url}?flik=installningar&del=${del}`, offenders, ready);
  }
  await visit(page, "/installningar", offenders, (p) => p.getByRole("heading", { name: "Ditt konto", level: 1 }));
  // Konto's sections start closed: audit them open too.
  await openAllAccountSections(page);
  offenders.push(...formatOffenders("/installningar (open)", await auditBorders(page)));
  await visit(page, `/meetings/ny/${org.id}`, offenders, (p) => p.getByRole("checkbox", { name: "Alla i rummet vet att mötet spelas in och transkriberas, att ljudet sparas i upp till 90 dagar och att de kan be om paus" }));

  expect(offenders, "double borders (box in a box, or lines that touch)").toEqual([]);
});

test("no double borders: a company in Organisationer, its tabs, Funktioner and its start screen @phone", async ({ db, signedIn, newEmail }, info) => {
  // A company of its own (create_foretag, as "Skapa en organisation" › Företag does), owned by a fresh account.
  const email = newEmail("vd");
  const userId = await ensureUser(db, email);
  const name = `Ramlösa Bygg ${Date.now().toString(36)}`;
  const { data: id, error } = await db.rpc("create_foretag", { p_user: userId, p_name: name, p_root_name: "Ledning", p_person_name: "Vera Dahl" });
  if (error) throw new Error(`create_foretag: ${error.message}`);
  // Kunder is a module (0072): on (it has no tab any more; the Möten cards are audited instead).
  const on = await db.from("orgs").update({ customers_enabled: true }).eq("id", id);
  if (on.error) throw new Error(`customers on: ${on.error.message}`);
  const { page } = await signedIn(email, "/orgs");
  await sizeFor(page, info);
  const offenders: string[] = [];

  await visit(page, "/orgs", offenders, (p) => p.getByRole("region", { name: "Dina organisationer" }).getByRole("link", { name }));
  const tab = (label: string) => (p: Page) => p.getByRole("navigation", { name: "Organisationens vyer" }).getByRole("link", { name: label, exact: true }).and(p.locator('[aria-current="page"]'));
  await visit(page, `/orgs/${id}`, offenders, tab("Möten"));
  // The tree (0062), now under Inställningar › Medlemmar: the canvas card on a desktop, the list row on a phone.
  await visit(page, `/orgs/${id}?flik=personer`, offenders, (p) =>
    p.locator('[data-person-card="Vera Dahl"], [data-person-row="Vera Dahl"]').filter({ visible: true }).first(),
  );
  await visit(page, `/orgs/${id}?flik=installningar&del=funktioner`, offenders, (p) => p.getByRole("heading", { name: "Åtkomst och stadgar", exact: true }));
  await visit(page, `/meetings/ny/${id}`, offenders, (p) => p.getByRole("heading", { name: "Innan ni börjar" }));

  expect(offenders, "double borders (box in a box, or lines that touch)").toEqual([]);
});

test("no double borders: Privat @phone", async ({ signedIn, newEmail }, info) => {
  const { page } = await signedIn(newEmail("privat-kanter"), "/privat");
  await sizeFor(page, info);
  const offenders: string[] = [];
  await visit(page, "/privat", offenders, (p) => p.getByRole("heading", { name: "Privat", level: 1 }));
  expect(offenders, "double borders (box in a box, or lines that touch)").toEqual([]);
});
