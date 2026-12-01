import type { Locator, Page } from "@playwright/test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ADMIN_EMAIL } from "../env";
import { ensureUser, expect, expectAccessible, test, treeAsList } from "../fixtures";

// "Leder tillsammans" (0075), LiU-like: Simon at the top with Hanna and Ivar reporting to him, Mia
// under Hanna and Noa under Ivar; Martin and Daniel at the top too. The admin drags Martin's card
// onto Simon's and picks "Leder tillsammans med Simon", then gives Daniel the same through the edit
// dialog (the keyboard way). The three are one card; Hanna and Ivar report to it. Visibility per
// level: every co-head sees Mia's team, Noa (a sibling team) doesn't, nobody below sees the top's.
// "Möte för" names the shared team after all three. Daniel leaves through the box's menu. On a
// phone the list has the same choice as a select.

const must = <T>(what: string, r: { data: T; error: { message: string } | null }): T => {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r.data;
};

async function shot(page: Page, name: string) {
  const body = await page.screenshot({ fullPage: true });
  await test.info().attach(name, { body, contentType: "image/png" });
  // Kept as files too (the CI uploads test-results), for review.
  await page.screenshot({ fullPage: true, path: test.info().outputPath(`${name}.png`) });
}

const card = (page: Page, name: string) => page.locator(`.react-flow__node:has([data-person-card="${name}"])`);

async function drag(page: Page, from: Locator, to: Locator) {
  const a = (await from.boundingBox())!;
  const b = (await to.boundingBox())!;
  const start = { x: a.x + a.width / 2, y: a.y + a.height / 2 };
  const end = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  for (let i = 1; i <= 20; i++) await page.mouse.move(start.x + ((end.x - start.x) * i) / 20, start.y + ((end.y - start.y) * i) / 20);
  await page.mouse.up();
}

const saved = (page: Page) => expect(page.locator('.tree-canvas[data-saving="0"]')).toBeVisible({ timeout: 15_000 });

type Name = "Simon" | "Martin" | "Daniel" | "Hanna" | "Ivar" | "Mia" | "Noa";
const NAMES: Name[] = ["Simon", "Martin", "Daniel", "Hanna", "Ivar", "Mia", "Noa"];

/**
 * A company owned by the shared admin with the LiU-like tree, written as the 0062/0075 functions
 * would (the service role has no admin session): Simon leads Hanna and Ivar; Hanna leads Mia, Ivar
 * Noa; Martin and Daniel at the top, leading nobody. Every person has an account.
 */
async function liu(db: SupabaseClient, email: (n: string) => string) {
  const admin = await ensureUser(db, ADMIN_EMAIL);
  const orgId = must("create", await db.rpc("create_foretag", { p_user: admin, p_name: `LiU-lika ${Date.now().toString(36)}`, p_root_name: "Ledning", p_person_name: "Admin Adminsson" })) as string;
  const top = (must("top", await db.from("groups").select("id").eq("org_id", orgId).is("parent_group_id", null).single()) as { id: string }).id;
  const emails = Object.fromEntries(NAMES.map((n) => [n, email(n.toLowerCase())])) as Record<Name, string>;
  const users = {} as Record<Name, string>;
  for (const n of NAMES) users[n] = await ensureUser(db, emails[n]);
  must("members", await db.from("org_members").insert(NAMES.map((n) => ({ org_id: orgId, user_id: users[n], role: "member" }))));
  const rows = must("people", await db.from("people").insert(NAMES.map((n) => ({ org_id: orgId, name: `${n} Topp`, member_user_id: users[n] }))).select("id, name")) as { id: string; name: string }[];
  const p = Object.fromEntries(NAMES.map((n) => [n, rows.find((r) => r.name === `${n} Topp`)!.id])) as Record<Name, string>;
  const team = async (head: Name, parent: string) => {
    const id = (must(`team ${head}`, await db.from("groups").insert({ org_id: orgId, name: `team ${p[head].slice(0, 12)}`, parent_group_id: parent, head_person_id: p[head] }).select("id").single()) as { id: string }).id;
    must(`heads ${head}`, await db.from("group_heads").insert({ group_id: id, person_id: p[head] }));
    return id;
  };
  const place = async (n: Name, group: string) => must(`place ${n}`, await db.from("people").update({ group_id: group }).eq("id", p[n]));
  for (const n of ["Simon", "Martin", "Daniel"] as Name[]) await place(n, top);
  const simons = await team("Simon", top);
  await place("Hanna", simons);
  await place("Ivar", simons);
  const hannas = await team("Hanna", simons);
  const ivars = await team("Ivar", simons);
  await place("Mia", hannas);
  await place("Noa", ivars);
  return { orgId, url: `/orgs/${orgId}?flik=personer`, top, simons, hannas, ivars, p, users, emails, admin };
}

/** Martin and Daniel lead together with Simon (0075), as the canvas leaves it: one team, three heads, all three at the top. */
async function coHeads(db: SupabaseClient, c: Awaited<ReturnType<typeof liu>>) {
  must("co-heads", await db.from("group_heads").insert([c.p.Martin, c.p.Daniel].map((person_id) => ({ group_id: c.simons, person_id }))));
}

const headsOf = async (db: SupabaseClient, group: string) =>
  (must("heads", await db.from("group_heads").select("person_id").eq("group_id", group)) as { person_id: string }[]).map((r) => r.person_id).sort();

// One flow in three tests, each on a company of its own: the canvas makes the box; who sees what
// with it; one of the three leaves it.

test("Leder tillsammans: drag onto a card, choose, one card for three", async ({ page, db, newEmail }) => {
  test.skip(test.info().project.name !== "desktop", "the canvas is the desktop view");
  test.setTimeout(120_000);
  const c = await liu(db, newEmail);
  const heads = () => headsOf(db, c.simons);

  await page.goto(c.url);
  const canvas = page.getByRole("region", { name: "Personerna som karta" });
  await expect(canvas).toBeVisible({ timeout: 30_000 });
  await canvas.getByRole("button", { name: "Ordna automatiskt" }).click();
  await saved(page);
  await expect(card(page, "Martin Topp")).toBeVisible();

  // Drag Martin's card onto Simon's: a small choice, not a silent "reports to".
  await drag(page, card(page, "Martin Topp").locator("h3"), card(page, "Simon Topp").locator("h3"));
  const choice = canvas.getByRole("group", { name: "Släpp: välj hur Simon Topp" });
  await expect(choice).toBeVisible();
  await expect(choice.getByRole("button", { name: /Rapporterar till Simon Topp/ })).toBeVisible();
  await shot(page, "1-valet");
  // The keyboard (the choice takes focus): never a pointer landing on a card that is settling back.
  await choice.getByRole("button", { name: /Leder tillsammans med Simon Topp/ }).press("Enter", { timeout: 15_000 });
  await expect(page.getByRole("status").filter({ hasText: "Martin Topp leder nu tillsammans med Simon Topp." })).toBeVisible();
  await expect.poll(heads, { timeout: 15_000 }).toEqual([c.p.Simon, c.p.Martin].sort());

  // Daniel through the edit dialog (keyboard): "Leder tillsammans med …".
  await card(page, "Daniel Topp").focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Daniel Topp leder tillsammans med").selectOption(c.p.Simon);
  await dialog.getByRole("button", { name: "Spara" }).click();
  await expect.poll(heads, { timeout: 15_000 }).toEqual([c.p.Simon, c.p.Martin, c.p.Daniel].sort());
  // Every co-head sits where Simon sits (the top).
  const groups = must("groups", await db.from("people").select("group_id").in("id", [c.p.Simon, c.p.Martin, c.p.Daniel])) as { group_id: string }[];
  expect(groups.map((g) => g.group_id)).toEqual([c.top, c.top, c.top]);

  // One card for the three; arrows from it to the heads below.
  const box = canvas.locator('[data-box="Simon Topp · Martin Topp · Daniel Topp"]');
  await expect(box).toBeVisible({ timeout: 15_000 });
  await expect(card(page, "Martin Topp")).toHaveCount(0);
  await expect(canvas.getByRole("group", { name: "Hanna Topp rapporterar till Simon Topp · Martin Topp · Daniel Topp" })).toBeAttached();
  await expect(canvas.getByRole("group", { name: "Ivar Topp rapporterar till Simon Topp · Martin Topp · Daniel Topp" })).toBeAttached();
  await saved(page);
  await expectAccessible(page);
  await shot(page, "2-en-ruta");
});

test("Leder tillsammans: visibility per level; Möte för names the shared team", async ({ db, signedIn, newEmail }) => {
  test.skip(test.info().project.name !== "desktop", "the canvas spec's flow: desktop");
  test.setTimeout(120_000);
  const c = await liu(db, newEmail);
  await coHeads(db, c);

  // Visibility per level (the database's rule, through the app's own RPC): meetings for Mia's team,
  // for the box's level (the top), and for the box's team.
  const meeting = async (group: string, by: string) =>
    (must("meeting", await db.from("meetings").insert({ org_id: c.orgId, started_by: by, doc_id: "doc", notes_tab_id: "t.0", status: "done", group_id: group }).select("id").single()) as { id: string }).id;
  const forMia = await meeting(c.hannas, c.users.Mia);
  const atTop = await meeting(c.top, c.users.Simon);
  const forBox = await meeting(c.simons, c.users.Hanna);
  const sees = async (n: Name, m: string) => must("see", await db.rpc("foretag_can_see", { p_user: c.users[n], p_meeting_id: m })) as boolean;
  for (const n of ["Simon", "Martin", "Daniel"] as Name[]) {
    expect(await sees(n, forMia), `${n} sees Mia's team`).toBe(true);
    expect(await sees(n, atTop), `${n} sees the top`).toBe(true);
  }
  expect(await sees("Noa", forMia), "a sibling team").toBe(false);
  for (const n of ["Hanna", "Ivar", "Mia", "Noa"] as Name[]) expect(await sees(n, atTop), `${n} below the box`).toBe(false);
  expect(await sees("Mia", forBox), "a member below the heads").toBe(false);

  // In the app: Martin (a co-head) sees Mia's team's meeting, Noa doesn't; the box's team is named after all three.
  const { page: m } = await signedIn(c.emails.Martin, `/orgs/${c.orgId}`);
  await expect(m.locator(`a[href*="${forMia}"]`).first()).toBeVisible({ timeout: 30_000 });
  await expect(m.getByText("Simon, Martin och Daniels team").first()).toBeVisible();
  const { page: n } = await signedIn(c.emails.Noa, `/orgs/${c.orgId}`);
  await expect(n.getByRole("heading", { level: 1 })).toBeVisible({ timeout: 30_000 });
  await expect(n.locator(`a[href*="${forMia}"]`)).toHaveCount(0);

  // "Starta → Möte för" for Martin offers the shared team by its name.
  await m.goto(`/meetings/ny/${c.orgId}`);
  await expect(m.getByRole("option", { name: "Simon, Martin och Daniels team" }).or(m.getByText("Simon, Martin och Daniels team")).first()).toBeAttached({ timeout: 30_000 });
  await shot(m, "3-mote-for");
});

test("Leder tillsammans: Lämna from the box's menu; the others keep it", async ({ page, db, newEmail }) => {
  test.skip(test.info().project.name !== "desktop", "the canvas is the desktop view");
  test.setTimeout(120_000);
  const c = await liu(db, newEmail);
  await coHeads(db, c);
  const heads = () => headsOf(db, c.simons);

  await page.goto(c.url);
  const canvas = page.getByRole("region", { name: "Personerna som karta" });
  await expect(canvas).toBeVisible({ timeout: 30_000 });
  await expect(canvas.locator('[data-box="Simon Topp · Martin Topp · Daniel Topp"]')).toBeVisible({ timeout: 15_000 });

  // Lämna, from the box's menu (Enter on the card): the others keep it; Hanna still reports to it.
  await canvas.locator('.react-flow__node:has([data-box="Simon Topp · Martin Topp · Daniel Topp"])').focus();
  await page.keyboard.press("Enter");
  await page.getByRole("menuitem", { name: /Daniel Topp lämnar/ }).click();
  await expect.poll(heads, { timeout: 15_000 }).toEqual([c.p.Simon, c.p.Martin].sort());
  await expect(canvas.locator('[data-box="Simon Topp · Martin Topp"]')).toBeVisible({ timeout: 15_000 });
  await expect(card(page, "Daniel Topp")).toBeVisible();
  expect((must("hanna", await db.from("people").select("group_id").eq("id", c.p.Hanna).single()) as { group_id: string }).group_id).toBe(c.simons);
  await saved(page);
  await shot(page, "4-lamna");
});

test("Leder tillsammans on a phone: the list's select @phone", async ({ page, db, newEmail }) => {
  test.skip(test.info().project.name !== "phone", "phone width only");
  test.setTimeout(120_000);
  const c = await liu(db, newEmail);
  await page.goto(c.url);
  await expect(page.getByLabel("Martin Topp leder tillsammans med")).toBeVisible({ timeout: 30_000 });
  // Someone who leads people alone can't (move them first): no select for Hanna.
  await expect(page.getByLabel("Hanna Topp leder tillsammans med")).toHaveCount(0);
  await page.getByLabel("Martin Topp leder tillsammans med").selectOption(c.p.Simon);
  await expect(page.getByLabel("Martin Topp leder tillsammans med")).toHaveValue(c.p.Simon, { timeout: 15_000 });
  await expect(page.locator('[data-box-label="Simon Topp · Martin Topp"]')).toBeVisible();
  const heads = (must("heads", await db.from("group_heads").select("person_id").eq("group_id", c.simons)) as { person_id: string }[]).map((r) => r.person_id).sort();
  expect(heads).toEqual([c.p.Simon, c.p.Martin].sort());
  await expectAccessible(page);
  await shot(page, "5-telefon");
  // Leave from the same select.
  await page.getByLabel("Martin Topp leder tillsammans med").selectOption("");
  await expect(page.getByLabel("Martin Topp leder tillsammans med")).toHaveValue("", { timeout: 15_000 });
});

test("Leder tillsammans in the list on a desktop (Lista) works the same", async ({ page, db, newEmail }) => {
  test.skip(test.info().project.name !== "desktop", "desktop list");
  test.setTimeout(120_000);
  const c = await liu(db, newEmail);
  await treeAsList(page);
  await page.goto(c.url);
  await page.getByLabel("Daniel Topp leder tillsammans med").selectOption(c.p.Simon);
  await expect(page.getByLabel("Daniel Topp leder tillsammans med")).toHaveValue(c.p.Simon, { timeout: 15_000 });
  await expect.poll(async () => (await db.from("group_heads").select("person_id").eq("group_id", c.simons)).data?.length ?? 0).toBe(2);
});
