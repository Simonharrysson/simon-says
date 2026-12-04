import type { Page } from "@playwright/test";
import { ensureUser, expect, expectAccessible, test } from "../fixtures";

// Organisationer (0072): Föreningar and Företag are one concept. The top rail is Hem · Privat ·
// Organisationer · Konto; /orgs lists every org with a small type label; /foretag redirects there
// (301); Inställningar › Fler funktioner switches the modules, and the tabs follow (Kunder). Fictional data.

const must = <T>(what: string, r: { data: T; error: { message: string } | null }): T => {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r.data;
};

/** A full-page screenshot in the report (checked by eye at desktop and 390 px). */
async function snap(page: Page, name: string) {
  await test.info().attach(name, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
}

test("the rail says Organisationer, one list holds both kinds, /foretag redirects @phone", async ({ db, signedIn, newEmail, seedOrg }) => {
  const email = newEmail("orgs");
  const userId = await ensureUser(db, email);
  const forening = await seedOrg({ admin: email, name: `Exempelföreningen ${Date.now().toString(36)}` });
  const company = `Exempelbolaget ${Date.now().toString(36)} AB`;
  must("company", await db.rpc("create_foretag", { p_user: userId, p_name: company, p_root_name: "Ledning", p_person_name: "Vera Dahl" }));
  const { page } = await signedIn(email, "/hem");

  const rail = page.getByRole("navigation", { name: "Huvudmeny" });
  // With orgs, Organisationer is the organisation switcher (org-switcher.spec.ts); its menu leads to the list.
  await expect(rail.locator("[data-slider-key]")).toHaveText(["Hem", "Privat", "Organisationer", "Konto"]);
  await expect(rail.getByRole("button", { name: "Organisationer" })).toBeVisible();
  await expect(rail.getByRole("link", { name: "Företag", exact: true })).toHaveCount(0);
  await rail.getByRole("button", { name: "Organisationer" }).click();
  await page.getByRole("dialog", { name: "Byt organisation" }).or(page.getByRole("menu")).getByText("Alla organisationer").click();
  await expect(page).toHaveURL(/\/orgs$/);
  await expect(page.getByRole("heading", { name: "Organisationer", level: 1 })).toBeVisible();

  const list = page.getByRole("region", { name: "Dina organisationer" });
  // One kind of organisation in the UI (PR E): both listed by name, never a type label.
  for (const name of [forening.name, company]) {
    await expect(list.getByRole("link", { name })).toBeVisible();
    await expect(list.getByRole("link", { name })).not.toContainText(/Förening|Företag|Annat/);
  }
  await expectAccessible(page);
  await snap(page, "organisationer-lista");

  // An old /foretag link: a permanent redirect to the one list.
  const res = await page.request.get("/foretag", { maxRedirects: 0 });
  expect(res.status()).toBe(301);
  expect(res.headers()["location"]).toMatch(/\/orgs$/);
  await page.goto("/foretag");
  await expect(page).toHaveURL(/\/orgs$/);
  // A company's page sits under Organisationer too.
  await list.getByRole("link", { name: company }).click();
  await expect(page.getByRole("heading", { name: company, level: 1 })).toBeVisible();
  await expect(rail.getByRole("button", { name: "Organisationer" })).toHaveAttribute("aria-current", "page");
});

test("Fler funktioner: no Kunder switch and no Kunder tab, even with the old module on; the tree asks first; a company stays one and has no stadgar @phone", async ({ db, signedIn, newEmail }) => {
  const email = newEmail("funktioner");
  const userId = await ensureUser(db, email);
  const name = `Funktionsbolaget ${Date.now().toString(36)} AB`;
  const id = must("company", await db.rpc("create_foretag", { p_user: userId, p_name: name, p_root_name: "Ledning", p_person_name: "Vera Dahl" })) as string;
  const { page } = await signedIn(email, `/orgs/${id}?flik=installningar&del=funktioner`);
  // One set of words for every organisation (PR E), a company too.
  const tabs = page.getByRole("navigation", { name: "Organisationens vyer" });
  // The views are named for every organisation alike: no company-only "Företagets vyer".
  await expect(tabs).toHaveCount(1);
  await expect(page.getByRole("navigation", { name: "Företagets vyer" })).toHaveCount(0);
  const sections = page.getByRole("navigation", { name: "Inställningarnas delar" });
  await expect(sections.getByRole("link", { name: "Medlemmar", exact: true })).toBeVisible();
  await expect(sections.getByRole("link", { name: "Organisationen", exact: true })).toBeVisible();
  await expect(sections.getByRole("link", { name: "Teamet och medlemmar" })).toHaveCount(0);
  await expect(sections.getByRole("link", { name: "Styrelsen och medlemmar" })).toHaveCount(0);
  await expect(sections.getByRole("link", { name: "Företaget", exact: true })).toHaveCount(0);

  const panel = page.getByRole("region", { name: "Åtkomst och stadgar" });
  // Vem ser vilka möten? (0100): a company stays one; its only other choice is its tree off.
  // This admin is not on the Företag allow-list: the setting still shows and works.
  const access = panel.getByRole("radiogroup", { name: "Vem ser vilka möten?" });
  await expect(access.getByRole("radio", { name: "Grupper och egen kalender (test)" })).toBeChecked();
  await expect(access.getByRole("radio")).toHaveCount(2);
  await expect(access.getByRole("radio", { name: "Var och en ser sin grupps möten" })).toHaveCount(0);
  await expect(panel.getByText("Egen kalender går inte att stänga av.")).toBeVisible();
  // Kunder is gone from the UI (PR E): no switch.
  await expect(panel.getByRole("switch", { name: "Kunder" })).toHaveCount(0);
  // Stadgar is a förening's: no switch here.
  await expect(panel.getByText("Stadgar och ert anteckningsformat")).toHaveCount(0);
  // The preset hint names no kind.
  await expect(panel.getByText(/Förinställt för/)).toHaveCount(0);
  await expect(tabs.getByRole("link", { name: "Kunder" })).toHaveCount(0);
  await expectAccessible(page);
  await snap(page, "funktioner-foretag");

  // An org that had the old module on (its data stays): still no Kunder tab; an old link lands on Möten.
  must("modules", await db.from("orgs").update({ customers_enabled: true }).eq("id", id));
  await page.reload();
  await expect(panel.getByRole("switch", { name: "Kunder" })).toHaveCount(0);
  await expect(tabs.getByRole("link", { name: "Kunder" })).toHaveCount(0);
  await page.goto(`/orgs/${id}?flik=kunder`);
  await expect(page).toHaveURL(new RegExp(`/orgs/${id}$`));
  await expect(tabs.getByRole("link", { name: "Möten" })).toHaveAttribute("aria-current", "page");
  expect((must("org", await db.from("orgs").select("customers_enabled").eq("id", id).single()) as { customers_enabled: boolean }).customers_enabled).toBe(true);

  // The tree (on for a company): turning it off asks first and says what opens; the kind stays.
  await page.goto(`/orgs/${id}?flik=installningar&del=funktioner`);
  const org = async () => must("org", await db.from("orgs").select("kind, groups_enabled").eq("id", id).single()) as { kind: string; groups_enabled: boolean };
  await access.getByText("Alla ser alla möten", { exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Låta alla se alla möten?" });
  await expect(dialog.getByText("Alla medlemmar ser då alla möten som inte är privata, även gruppernas.")).toBeVisible();
  await snap(page, "funktioner-trad-av");
  await dialog.getByRole("button", { name: "Avbryt" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(access.getByRole("radio", { name: "Grupper och egen kalender (test)" })).toBeChecked();
  expect(await org()).toEqual({ kind: "foretag", groups_enabled: true });
  await access.getByText("Alla ser alla möten", { exact: true }).click();
  await dialog.getByRole("button", { name: "Låt alla se" }).click();
  await expect.poll(org, { timeout: 15_000 }).toEqual({ kind: "foretag", groups_enabled: false });
  await expect(access.getByRole("radio", { name: "Alla ser alla möten" })).toBeChecked();
  // On again: its own question (nothing one way), then saved.
  await access.getByText("Grupper och egen kalender (test)", { exact: true }).click();
  await page.getByRole("dialog", { name: "Slå på trädet igen?" }).getByRole("button", { name: "Slå på" }).click();
  await expect.poll(org, { timeout: 15_000 }).toEqual({ kind: "foretag", groups_enabled: true });
});

test("a förening: Fler funktioner offers stadgar, and who sees which meetings from one setting @phone", async ({ page, seedOrg, db }) => {
  const org = await seedOrg({ people: ["Erik Lund"] });
  await page.goto(`${org.url}?flik=installningar&del=funktioner`);
  const panel = page.getByRole("region", { name: "Åtkomst och stadgar" });
  await expect(panel.getByRole("switch", { name: "Stadgar och ert anteckningsformat" })).toBeChecked();
  await expect(panel.getByRole("switch", { name: "Kunder" })).toHaveCount(0);
  // Stadgar's preset is on; the hint names no kind (PR E).
  await expect(panel.getByText("Förinställt: på")).toBeVisible();
  await expect(panel.getByText(/Förinställt för/)).toHaveCount(0);

  // Vem ser vilka möten? (0100): a new förening is "Alla ser alla möten". Every change asks first:
  // groups on says what stops (links that no longer fit), back to everyone says what opens.
  const access = panel.getByRole("radiogroup", { name: "Vem ser vilka möten?" });
  const groupsOn = async () => (await db.from("orgs").select("groups_enabled").eq("id", org.id).single()).data?.groups_enabled;
  await expect(access.getByRole("radio", { name: "Alla ser alla möten" })).toBeChecked();
  // The test choice: this admin is on the Företag allow-list (e2e's ADMIN_EMAIL).
  await expect(access.getByRole("radio", { name: "Grupper och egen kalender (test)" })).not.toBeChecked();
  await access.getByText("Var och en ser sin grupps möten", { exact: true }).click();
  const on = page.getByRole("dialog", { name: "Var och en ser sin grupps möten?" });
  await expect(on.getByText("Länkar som inte längre stämmer slutar fungera.")).toBeVisible();
  await expect(on.getByText("Möten som redan sparats i Google Docs ligger kvar i Drive-mappen.")).toBeVisible();
  // Only an admin here, and admins see everything: nobody counted as without a place.
  await expect(on.getByText(/inte kopplad av en admin/)).toHaveCount(0);
  await on.getByRole("button", { name: "Slå på" }).click();
  await expect.poll(groupsOn, { timeout: 15_000 }).toBe(true);
  await expect(access.getByRole("radio", { name: "Var och en ser sin grupps möten" })).toBeChecked();
  await access.getByText("Alla ser alla möten", { exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Låta alla se alla möten?" });
  await expect(dialog.getByText("Alla medlemmar ser då alla möten som inte är privata, även gruppernas.")).toBeVisible();
  await dialog.getByRole("button", { name: "Avbryt" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(access.getByRole("radio", { name: "Var och en ser sin grupps möten" })).toBeChecked();
  expect(await groupsOn()).toBe(true);
  await access.getByText("Alla ser alla möten", { exact: true }).click();
  await dialog.getByRole("button", { name: "Låt alla se" }).click();
  await expect.poll(groupsOn, { timeout: 15_000 }).toBe(false);
  await expect(access.getByRole("radio", { name: "Alla ser alla möten" })).toBeChecked();
  // Stadgar off: the format card goes. It sits in Fler funktioner (remembered open since the link
  // above), never in the Möten section itself.
  await page.goto(`${org.url}?flik=installningar&del=moten`);
  await expect(page.locator('[data-settings-section="moten"]').getByRole("heading", { name: "Under mötet", exact: true })).toBeVisible();
  await expect(page.locator('[data-settings-section="moten"]').getByRole("heading", { name: "Mötesformat", exact: true })).toHaveCount(0);
  await page.goto(`${org.url}?flik=installningar&del=funktioner`);
  await expect(page.getByRole("heading", { name: "Mötesformat", exact: true })).toBeVisible();
  await panel.getByRole("switch", { name: "Stadgar och ert anteckningsformat" }).click();
  await expect(panel.getByRole("switch", { name: "Stadgar och ert anteckningsformat" })).not.toBeChecked();
  await expect(panel.getByText("Sparat")).toBeVisible({ timeout: 15_000 });
  await page.reload();
  await expect(panel.getByRole("switch", { name: "Stadgar och ert anteckningsformat" })).not.toBeChecked();
  await expect(page.getByRole("heading", { name: "Mötesformat", exact: true })).toHaveCount(0);
  await expectAccessible(page);
});
