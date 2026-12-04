import { mkdirSync } from "node:fs";
import type { Page } from "@playwright/test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { auditBorders, formatOffenders } from "../border-audit";
import { ensureUser, expect, expectAccessible, test } from "../fixtures";

// The organisation switcher (components/orgs/OrgSwitcher.tsx, lib/orgs/switch.ts): the top rail's
// Organisationer and the org header's chevron open a menu of the user's orgs (mark, name, type;
// the current one checked) with "Alla organisationer" and "Skapa organisation". A switch keeps
// the tab and Inställningar's section where the target has them, else its default tab. A phone
// gets the same list in a bottom sheet. Fictional data.

const must = <T>(what: string, r: { data: T; error: { message: string } | null }): T => {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r.data;
};

interface Three {
  email: string;
  /** A förening, admin. */
  a: { id: string; name: string };
  /** A företag, admin. */
  b: { id: string; name: string };
  /** "Annat", member only. */
  c: { id: string; name: string };
}

/** One user in three orgs: a förening and a company they run, and a group where they are a member. */
async function threeOrgs(db: SupabaseClient, email: string): Promise<Three> {
  const suffix = Date.now().toString(36);
  const userId = await ensureUser(db, email);
  const a = { name: `Kvarnby förening ${suffix}`, id: "" };
  a.id = (must("a", await db.from("orgs").insert({ name: a.name, created_by: null }).select("id").single()) as { id: string }).id;
  must("a member", await db.from("org_members").insert({ org_id: a.id, user_id: userId, role: "admin" }));
  const b = { name: `Bryggbolaget ${suffix} AB`, id: "" };
  b.id = must("b", await db.rpc("create_foretag", { p_user: userId, p_name: b.name, p_root_name: "Ledning", p_person_name: "Vera Dahl" })) as string;
  const c = { name: `Mossens grupp ${suffix}`, id: "" };
  c.id = (must("c", await db.from("orgs").insert({ name: c.name, created_by: null, kind: "annat" }).select("id").single()) as { id: string }).id;
  const owner = await ensureUser(db, `owner-${suffix}@e2e.test`);
  must("c members", await db.from("org_members").insert([
    { org_id: c.id, user_id: owner, role: "admin" },
    { org_id: c.id, user_id: userId, role: "member" },
  ]));
  return { email, a, b, c };
}

const rail = (page: Page) => page.getByRole("navigation", { name: "Huvudmeny" });
const railTrigger = (page: Page) => rail(page).getByRole("button", { name: "Organisationer" });
// Radix names the menu after its trigger (aria-labelledby): Organisationer, or the header's chevron.
const menu = (page: Page) => page.getByRole("menu");

async function noDoubleBorders(page: Page, where: string) {
  expect(formatOffenders(where, await auditBorders(page))).toEqual([]);
}

/** A screenshot for the PR (test-results is CI's report artifact). */
async function shot(page: Page, name: string) {
  mkdirSync("test-results/org-switcher", { recursive: true });
  await page.screenshot({ path: `test-results/org-switcher/${name}.png` });
}

test("the rail's switcher lists every org by name and keeps Inställningar › Möten", async ({ db, signedIn, newEmail }) => {
  const o = await threeOrgs(db, newEmail("switcher"));
  const { page } = await signedIn(o.email, `/orgs/${o.a.id}?flik=installningar&del=moten`);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.getByRole("heading", { name: o.a.name, level: 1 })).toBeVisible();

  // With orgs, Organisationer is the switcher's trigger (no longer a link).
  await expect(rail(page).getByRole("link", { name: "Organisationer", exact: true })).toHaveCount(0);
  await expect(railTrigger(page)).toHaveAttribute("aria-current", "page");
  await railTrigger(page).click();
  const m = menu(page);
  await expect(m).toBeVisible();
  const items = m.getByRole("menuitemradio");
  await expect(items).toHaveCount(3);
  // One kind of organisation in the UI (PR E): each org by its name, never a type label.
  for (const org of [o.a, o.b, o.c]) {
    await expect(m.getByRole("menuitemradio", { name: new RegExp(org.name) })).toBeVisible();
    await expect(m.getByRole("menuitemradio", { name: new RegExp(org.name) })).not.toContainText(/Förening|Företag|Annat/);
  }
  await expect(m.getByRole("menuitemradio", { name: new RegExp(o.a.name) })).toHaveAttribute("aria-checked", "true");
  await expect(m.getByRole("menuitemradio", { name: new RegExp(o.b.name) })).toHaveAttribute("aria-checked", "false");
  await expect(m.getByRole("menuitem", { name: "Alla organisationer" })).toHaveAttribute("href", "/orgs");
  await expect(m.getByRole("menuitem", { name: "Skapa organisation" })).toHaveAttribute("href", "/orgs#skapa");
  await expect(m.getByRole("searchbox")).toHaveCount(0);
  await noDoubleBorders(page, "switcher menu");
  await expectAccessible(page);
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await shot(page, `menu-1440-${scheme}`);
  }
  await page.emulateMedia({ colorScheme: "light" });

  // Admin in the company too: the same tab and section.
  await m.getByRole("menuitemradio", { name: new RegExp(o.b.name) }).click();
  await expect(page).toHaveURL(new RegExp(`/orgs/${o.b.id}\\?flik=installningar&del=moten$`));
  await expect(page.getByRole("heading", { name: o.b.name, level: 1 })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Inställningarnas delar" }).getByRole("link", { name: "Möten" })).toHaveAttribute("aria-current", "true");

  // The header's chevron opens the same switcher. A member-only org has no Inställningar: its default tab.
  await page.getByRole("main").getByRole("button", { name: "Byt organisation" }).click();
  await expect(menu(page).getByRole("menuitemradio", { name: new RegExp(o.b.name) })).toHaveAttribute("aria-checked", "true");
  await noDoubleBorders(page, "header switcher");
  await shot(page, "header-1440-light");
  await menu(page).getByRole("menuitemradio", { name: new RegExp(o.c.name) }).click();
  await expect(page).toHaveURL(new RegExp(`/orgs/${o.c.id}$`));
  await expect(page.getByRole("heading", { name: o.c.name, level: 1 })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Organisationens vyer" }).getByRole("link", { name: "Inställningar" })).toHaveCount(0);
});

test("the switcher by keyboard: arrows, type-ahead, Esc returns focus, Enter switches", async ({ db, signedIn, newEmail }) => {
  const o = await threeOrgs(db, newEmail("switcher-keys"));
  const { page } = await signedIn(o.email, `/orgs/${o.a.id}?flik=oversikt`);
  await expect(page.getByRole("heading", { name: o.a.name, level: 1 })).toBeVisible();
  await page.waitForLoadState("networkidle");

  const trigger = railTrigger(page);
  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(menu(page)).toBeVisible();
  // Arrows move through the orgs.
  await page.keyboard.press("ArrowDown");
  await expect(menu(page).locator(":focus")).toHaveCount(1);
  // Esc closes and focus is back on the trigger.
  await page.keyboard.press("Escape");
  await expect(menu(page)).toHaveCount(0);
  await expect(trigger).toBeFocused();

  // Type-ahead on the names, then Enter: Översikt is everyone's, so it is kept.
  await page.keyboard.press("Enter");
  await expect(menu(page)).toBeVisible();
  await page.keyboard.type("M");
  await expect(menu(page).getByRole("menuitemradio", { name: new RegExp(o.c.name) })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/orgs/${o.c.id}\\?flik=oversikt$`));
  await expect(page.getByRole("heading", { name: o.c.name, level: 1 })).toBeVisible();
});

test("on a phone the switcher is a sheet with the same list @phone", async ({ db, signedIn, newEmail }) => {
  const o = await threeOrgs(db, newEmail("switcher-phone"));
  const { page } = await signedIn(o.email, `/orgs/${o.a.id}?flik=oversikt`);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("heading", { name: o.a.name, level: 1 })).toBeVisible();
  await page.waitForLoadState("networkidle");

  // The rail fits the phone with the chevron.
  const right = await rail(page)
    .locator("a, button")
    .evaluateAll((els) => Math.max(...els.filter((l) => l.getClientRects().length > 0).map((l) => l.getBoundingClientRect().right)));
  expect(right).toBeLessThanOrEqual(390);

  await railTrigger(page).click();
  const sheet = page.getByRole("dialog", { name: "Byt organisation" });
  await expect(sheet).toBeVisible();
  await expect(menu(page)).toHaveCount(0);
  await expect(sheet.getByRole("option")).toHaveCount(5);
  await expect(sheet.getByRole("option", { name: new RegExp(o.b.name) })).toBeVisible();
  await expect(sheet.getByRole("option", { name: new RegExp(o.b.name) })).not.toContainText(/Förening|Företag|Annat/);
  await expect(sheet.getByRole("option", { name: new RegExp(o.a.name) })).toContainText("(nuvarande)");
  await noDoubleBorders(page, "switcher sheet");
  await expectAccessible(page);
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await shot(page, `sheet-390-${scheme}`);
  }
  await page.emulateMedia({ colorScheme: "light" });

  await sheet.getByRole("option", { name: new RegExp(o.b.name) }).click();
  await expect(page).toHaveURL(new RegExp(`/orgs/${o.b.id}\\?flik=oversikt$`));
  await expect(page.getByRole("heading", { name: o.b.name, level: 1 })).toBeVisible();
  await expect(sheet).toHaveCount(0);
});

test("more than six orgs: a search field filters the switcher", async ({ db, signedIn, newEmail }) => {
  const email = newEmail("switcher-many");
  const userId = await ensureUser(db, email);
  const suffix = Date.now().toString(36);
  const names = ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf"].map((n) => `${n} klubb ${suffix}`);
  const ids: string[] = [];
  for (const name of names) {
    const { id } = must("org", await db.from("orgs").insert({ name, created_by: null }).select("id").single()) as { id: string };
    must("member", await db.from("org_members").insert({ org_id: id, user_id: userId, role: "admin" }));
    ids.push(id);
  }
  const { page } = await signedIn(email, `/orgs/${ids[0]}?flik=installningar&del=efter-motet`);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.getByRole("heading", { name: names[0], level: 1 })).toBeVisible();
  await page.waitForLoadState("networkidle");

  await railTrigger(page).click();
  // cmdk labels the field with the list's label (Byt organisation); the placeholder says what it does.
  const search = page.getByRole("combobox").and(page.getByPlaceholder("Sök organisation"));
  await expect(search).toBeFocused();
  await expect(page.getByRole("option")).toHaveCount(9);
  await noDoubleBorders(page, "switcher search");
  await expectAccessible(page);
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await shot(page, `search-1440-${scheme}`);
  }
  await page.emulateMedia({ colorScheme: "light" });
  await search.fill("golf");
  await expect(page.getByRole("option", { name: new RegExp(names[6]) })).toBeVisible();
  await expect(page.getByRole("option", { name: new RegExp(names[1]) })).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/orgs/${ids[6]}\\?flik=installningar&del=efter-motet$`));
  await expect(page.getByRole("heading", { name: names[6], level: 1 })).toBeVisible();
});

test("no orgs: a plain link; the first org created brings the switcher without a reload", async ({ db, signedIn, newEmail }) => {
  const email = newEmail("switcher-first");
  await ensureUser(db, email);
  const { page } = await signedIn(email, "/orgs");
  await expect(page.getByRole("heading", { name: "Organisationer", level: 1 })).toBeVisible();
  await expect(rail(page).getByRole("link", { name: "Organisationer", exact: true })).toBeVisible();
  await expect(railTrigger(page)).toHaveCount(0);

  const name = `Ekbackens förening ${Date.now().toString(36)}`;
  const create = page.getByRole("region", { name: "Skapa en organisation" });
  await create.getByLabel("Namn").fill(name);
  await create.getByRole("button", { name: "Skapa" }).click();
  await expect(page).toHaveURL(/\/orgs\/[0-9a-f-]{36}\/kom-igang$/, { timeout: 30_000 });
  // The layout's list was read again (revalidatePath in the action): the switcher, with the new org.
  await railTrigger(page).click();
  await expect(menu(page).getByRole("menuitemradio", { name: new RegExp(name) })).toBeVisible();
  await expect(menu(page).getByRole("menuitemradio", { name: new RegExp(name) })).not.toContainText(/Förening|Företag|Annat/);
});
