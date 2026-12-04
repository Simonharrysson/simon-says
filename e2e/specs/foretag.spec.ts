import type { Page } from "@playwright/test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ownerOf } from "../../lib/groups/teams";
import { ADMIN_EMAIL } from "../env";
import { chooseCompany, ensureUser, expect, expectAccessible, fake, test, treeAsList } from "../fixtures";

// Företag (0050): the CEO (an allowed creator) creates a company and builds the tree in the UI,
// a developer starts a meeting for Utveckling, and visibility follows the tree: the developer and
// the head above see it, a Kommunikation member (a cousin) never does, the CEO sees everything.
// The customer page lists the meetings with a customer and their open tasks. A task from a CEO
// meeting for someone at the bottom waits for approval, and then reaches them as the task only.

const must = <T>(what: string, r: { data: T; error: { message: string } | null }): T => {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r.data;
};

/** A full-page screenshot in the report (checked by eye: layout at desktop and 390 px). */
async function snap(page: Page, name: string) {
  await test.info().attach(name, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
}

/** The top rail (Hem · Privat · Organisationer · Konto) stays on the screen, also at 390 px. Mobile emulation
 * widens the layout viewport to fit an overflow, so measure the last link against the screen. */
async function navFits(page: Page) {
  const width = page.viewportSize()!.width;
  const right = await page
    .getByRole("navigation", { name: "Huvudmeny" })
    // Links, and Organisationer's switcher button.
    .locator("a, button")
    .evaluateAll((links) => Math.max(...links.filter((l) => l.getClientRects().length > 0).map((l) => l.getBoundingClientRect().right)));
  expect(right, "top rail's right edge in px").toBeLessThanOrEqual(width);
}

interface Company {
  id: string;
  url: string;
  groups: Record<"root" | "heads" | "dev" | "com", string>;
  /** The head's name (their person row), and Kim Chef's person id. */
  names: { head: string; kim: string };
}

/** The CEO creates the company and its tree through the UI; the three colleagues join (as an invite would) and are placed in the UI. */
async function buildCompany(page: Page, db: SupabaseClient, people: { dev: string; head: string; com: string }): Promise<Company> {
  const name = `Testbolag ${Date.now().toString(36)}`;
  const nav = page.getByRole("navigation", { name: "Huvudmeny" });
  // Organisationer (0072): one list and one "Skapa en organisation"; a Företag is a kind there
  // (the allow-list only, lib/foretag/gate.ts). No Företag item in the top rail any more.
  await page.goto("/orgs");
  // This spec drives the list editor's forms (the canvas: group-canvas.spec.ts).
  await treeAsList(page);
  await expect(nav.getByRole("link", { name: "Företag", exact: true })).toHaveCount(0);
  // The switcher's button once the user has an org, a plain link before (org-switcher.spec.ts).
  await expect(nav.getByRole("button", { name: "Organisationer" }).or(nav.getByRole("link", { name: "Organisationer", exact: true }))).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { name: "Organisationer", level: 1 })).toBeVisible();
  await expectAccessible(page);
  await navFits(page);
  const create = page.getByRole("region", { name: "Skapa en organisation" });
  // A name only (0098): no question about who sees what on the create form.
  await expect(create.getByText("Grupper och egen kalender (test)")).toHaveCount(0);
  await create.getByLabel("Namn").fill(name);
  await create.getByRole("button", { name: "Skapa" }).click();
  // A new org starts in Kom igång (0073) (kom-igang.spec.ts walks it).
  await expect(page).toHaveURL(/\/orgs\/[0-9a-f-]{36}\/kom-igang$/, { timeout: 30_000 });
  await expect(page.getByRole("heading", { name: "Välkommen! Hur ser ni ut?", level: 1 })).toBeVisible();
  const id = new URL(page.url()).pathname.split("/")[2];
  await chooseCompany(page, db, id);
  await page.goto(`/orgs/${id}`);
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
  // Every org's pages sit under Organisationer; the back link leads there.
  await expect(nav.getByRole("button", { name: "Organisationer" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("main").getByRole("link", { name: "Organisationer", exact: true })).toHaveAttribute("href", "/orgs");
  // Listed in the one list by name, no type label (PR E); an old /foretag link lands there.
  await page.goto("/foretag");
  await expect(page).toHaveURL(/\/orgs$/);
  const listed = page.getByRole("region", { name: "Dina organisationer" }).getByRole("link", { name });
  await expect(listed).toBeVisible();
  await expect(listed).not.toContainText(/Förening|Företag|Annat/);
  await page.goto(`/orgs/${id}?flik=personer`);

  // People, not groups (0062): the colleagues join (the invite link's join_org) and show up under
  // "Utan plats"; the CEO draws who reports to whom. The head reports to the CEO and the developer
  // to the head; Kim Chef (no account) reports to the CEO and the communicator to Kim: two teams on
  // the same level, cousins.
  const ids = await Promise.all([ensureUser(db, people.dev), ensureUser(db, people.head), ensureUser(db, people.com)]);
  must("join", await db.from("org_members").insert(ids.map((user_id) => ({ org_id: id, user_id, role: "member" }))));
  await page.reload();
  const personByUser = async (userId: string) => (must("person", await db.from("people").select("id, name").eq("org_id", id).eq("member_user_id", userId).single()) as { id: string; name: string });
  const ceo = await personByUser(await ensureUser(db, ADMIN_EMAIL));
  const teamOf = async (managerId: string) => (await db.from("groups").select("id").eq("head_person_id", managerId).is("archived_at", null).maybeSingle()).data?.id ?? null;
  const reportTo = async (label: string, managerId: string) => {
    await page.getByLabel(`${label} rapporterar till`).selectOption(managerId);
    await expect.poll(() => teamOf(managerId), { timeout: 15_000 }).not.toBeNull();
  };
  // An account without a person row is listed by its address; reporting gives it a row (named by the address).
  await reportTo(people.head, ceo.id);
  const head = await personByUser(ids[1]);
  await reportTo(people.dev, head.id);
  const add = page.getByRole("region", { name: "Lägg till person" });
  await add.getByLabel("Namn", { exact: true }).fill("Kim Chef");
  await add.getByLabel("Roll (valfri)").fill("Kommunikationschef");
  await add.getByLabel("Rapporterar till").selectOption(ceo.id);
  await add.getByRole("button", { name: "Lägg till" }).click();
  await expect(page.getByLabel("Kim Chef rapporterar till")).toHaveValue(ceo.id, { timeout: 15_000 });
  const kim = (must("kim", await db.from("people").select("id, name").eq("org_id", id).eq("name", "Kim Chef").single()) as { id: string; name: string });
  await reportTo(people.com, kim.id);
  await expect(page.getByText("Ny grupp")).toHaveCount(0);
  await expectAccessible(page);
  await snap(page, "personer-placerade");

  const root = (must("root", await db.from("people").select("group_id").eq("id", ceo.id).single()) as { group_id: string }).group_id;
  return {
    id,
    url: `/orgs/${id}`,
    groups: { root, heads: (await teamOf(ceo.id))!, dev: (await teamOf(head.id))!, com: (await teamOf(kim.id))! },
    names: { head: head.name, kim: kim.id },
  };
}

/**
 * The same company and tree as `buildCompany` draws in the UI, written as the 0062/0075 functions
 * would (`person_team`: a team headed by the manager, under the manager's own group; the service
 * role has no admin session). For the tests below that start from a built tree; the building
 * itself is the first test's.
 */
async function seedCompany(db: SupabaseClient, people: { dev: string; head: string; com: string }): Promise<Company> {
  const admin = await ensureUser(db, ADMIN_EMAIL);
  const id = must("create", await db.rpc("create_foretag", { p_user: admin, p_name: `Testbolag ${Date.now().toString(36)}`, p_root_name: "Ledning", p_person_name: "Admin Adminsson" })) as string;
  const ceo = must("ceo", await db.from("people").select("id, group_id").eq("org_id", id).eq("member_user_id", admin).single()) as { id: string; group_id: string };
  const [dev, head, com] = await Promise.all([ensureUser(db, people.dev), ensureUser(db, people.head), ensureUser(db, people.com)]);
  must("join", await db.from("org_members").insert([dev, head, com].map((user_id) => ({ org_id: id, user_id, role: "member" }))));
  const team = async (headId: string, parent: string) => {
    const group = (must("team", await db.from("groups").insert({ org_id: id, name: `team ${headId.replace(/-/g, "").slice(0, 12)}`, parent_group_id: parent, head_person_id: headId }).select("id").single()) as { id: string }).id;
    must("heads", await db.from("group_heads").insert({ group_id: group, person_id: headId }));
    return group;
  };
  const person = async (row: { name: string; member_user_id?: string; group_id: string }) =>
    must("person", await db.from("people").insert({ org_id: id, ...row }).select("id, name").single()) as { id: string; name: string };
  // An account's row is named by its address, as reporting names it in the UI.
  const heads = await team(ceo.id, ceo.group_id);
  const headRow = await person({ name: people.head, member_user_id: head, group_id: heads });
  const kim = await person({ name: "Kim Chef", group_id: heads });
  const devTeam = await team(headRow.id, heads);
  const comTeam = await team(kim.id, heads);
  await person({ name: people.dev, member_user_id: dev, group_id: devTeam });
  await person({ name: people.com, member_user_id: com, group_id: comTeam });
  return { id, url: `/orgs/${id}`, groups: { root: ceo.group_id, heads, dev: devTeam, com: comTeam }, names: { head: headRow.name, kim: kim.id } };
}

/** The meeting's list on the company page: whether `page`'s user sees the meeting there. */
async function sees(page: Page, company: Company, meetingId: string, yes: boolean) {
  await page.goto(company.url);
  // In the list (the starter's Nästa möte card links to it too, as the meeting they just ended).
  const link = page.getByRole("region", { name: "Möten" }).locator(`a[href="/orgs/${company.id}/mote/${meetingId}"]`);
  if (yes) await expect(link).toBeVisible();
  else await expect(link).toHaveCount(0);
}

/**
 * The developer starts a meeting; "Möte för" is their own group. It ends; PR D: no Google Doc is
 * made (who sees the notes is the app's rule alone, `sees`).
 */
async function devMeeting(dev: Page, db: SupabaseClient, company: Company, people: { dev: string; head: string; com: string }) {
  const headsTeam = `${ownerOf(company.names.head, "sv")} team`;
  await expect(dev.getByText(`Du ser möten för ${headsTeam}, alla grupper under den och hela organisationen.`)).toBeVisible();
  // One org page for every kind (0072): the Nästa möte card's "Starta mötet".
  await dev.getByRole("link", { name: /^Starta mötet?$/ }).first().click();
  await expect(dev.getByRole("heading", { name: "Innan ni börjar" })).toBeVisible();
  await expect(dev.getByLabel("Möte för")).toHaveValue(company.groups.dev);
  await expect(dev.getByText(`Ser mötet: ${headsTeam}, cheferna ovanför och admins.`)).toBeVisible();
  const consent = dev.getByRole("checkbox", { name: "Alla i rummet vet att mötet spelas in och transkriberas, att ljudet sparas i upp till 90 dagar och att de kan be om paus" });
  await expect(async () => {
    await consent.check({ timeout: 2000 });
  }).toPass({ timeout: 30_000 });
  await expectAccessible(dev);
  await snap(dev, "starta-mote-for");
  await dev.getByRole("button", { name: "Starta mötet" }).click();
  await expect(dev.getByRole("heading", { name: "Namnrunda" })).toBeVisible({ timeout: 30_000 });
  const meetingId = dev.url().split("/").at(-1)!;
  await dev.getByRole("button", { name: "Klar, alla har sagt sitt namn" }).click();
  await expect(dev.getByRole("heading", { name: "Namnrunda" })).toHaveCount(0, { timeout: 30_000 });
  await dev.getByRole("button", { name: "Avsluta", exact: true }).click();
  await dev.getByRole("dialog", { name: "Avsluta mötet?" }).getByRole("button", { name: "Avsluta mötet" }).click();
  await expect(dev.getByRole("heading", { name: "Mötet är avslutat" })).toBeVisible({ timeout: 60_000 });

  const row = must("meeting", await db.from("meetings").select("group_id, private, doc_id, status").eq("id", meetingId).single()) as {
    group_id: string;
    private: boolean;
    doc_id: string | null;
    status: string;
  };
  expect(row).toMatchObject({ group_id: company.groups.dev, private: false, status: "done", doc_id: null });
  void people;
  return { meetingId };
}

// One flow in four tests, each on a company of its own (parallel, and none near its timeout): the
// tree built in the UI; a meeting and who sees it; no Kunder UI (PR E); a move that takes
// the meeting away from someone again.

test("Företag: create the company and build the tree in the UI @phone", async ({ db, signedIn, newEmail }) => {
  test.setTimeout(120_000);
  const people = { dev: newEmail("utvecklare"), head: newEmail("kommchef"), com: newEmail("kommunikator") };
  const { page: ceo } = await signedIn(ADMIN_EMAIL, "/hem");
  const company = await buildCompany(ceo, db, people);
  // The top and three teams: the CEO's (the heads'), and the head's and Kim's below it.
  expect(new Set(Object.values(company.groups).filter(Boolean)).size).toBe(4);
});

test("Företag: a developer starts a meeting for Utveckling; visibility per level @phone", async ({ db, signedIn, newEmail }) => {
  test.setTimeout(180_000);
  const people = { dev: newEmail("utvecklare"), head: newEmail("kommchef"), com: newEmail("kommunikator") };
  const company = await seedCompany(db, people);
  const { page: dev } = await signedIn(people.dev, company.url);
  const { meetingId } = await devMeeting(dev, db, company, people);

  await sees(dev, company, meetingId, true);
  const { page: head } = await signedIn(people.head, company.url);
  await sees(head, company, meetingId, true);
  const { page: ceo } = await signedIn(ADMIN_EMAIL, company.url);
  await sees(ceo, company, meetingId, true);
  await snap(ceo, "moten-vd");
  const { page: com } = await signedIn(people.com, company.url);
  await sees(com, company, meetingId, false);
  await com.goto(`/orgs/${company.id}/mote/${meetingId}`);
  await expect(com.getByRole("heading", { name: "Här finns ingenting" })).toBeVisible();
  await expectAccessible(com);
  // Nor the live page or the meeting's APIs (they read the meeting as the caller first: RLS).
  await com.goto(`/meetings/${meetingId}`);
  await expect(com.getByRole("heading", { name: "Här finns ingenting" })).toBeVisible();
  expect((await com.request.post(`/api/meetings/${meetingId}/token`, { data: {} })).status()).toBe(404);
  expect((await com.request.post(`/api/meetings/${meetingId}/end`, { data: {} })).status()).toBe(404);
  expect((await com.request.get(`/api/meetings/${meetingId}/tasks`)).status()).toBe(404);
  // Stadgar and the learned format are a förening's (0072): never a company's.
  expect((await com.request.post(`/api/orgs/${company.id}/formats`, { data: {} })).status()).toBe(404);
});

test("Företag: no Kunder switch, tab or customer page, even with the old module on; the data stays @phone", async ({ db, signedIn, newEmail }) => {
  test.setTimeout(120_000);
  const people = { dev: newEmail("utvecklare"), head: newEmail("kommchef"), com: newEmail("kommunikator") };
  const company = await seedCompany(db, people);
  const { page: ceo } = await signedIn(ADMIN_EMAIL, company.url);

  // Kunder is gone from the UI (PR E): no tab and no switch under Funktioner.
  await expect(ceo.getByRole("navigation", { name: "Organisationens vyer" }).getByRole("link", { name: "Kunder" })).toHaveCount(0);
  await ceo.goto(`${company.url}?flik=installningar&del=funktioner`);
  await expect(ceo.getByRole("radiogroup", { name: "Vem ser vilka möten?" }).getByRole("radio", { name: "Grupper och egen kalender (test)" })).toBeChecked();
  await expect(ceo.getByRole("switch", { name: "Kunder" })).toHaveCount(0);
  // An org that had the module on keeps its data; still nothing customer-specific shows.
  must("customers on", await db.from("orgs").update({ customers_enabled: true }).eq("id", company.id));

  // A meeting with Acme (found from a guest's domain) and its open task.
  const devId = await ensureUser(db, people.dev);
  const acme = must("customer", await db.rpc("customer_for_domain", { p_org_id: company.id, p_domain: "acme.se", p_name: "Acme" })) as string;
  const doc = await fake.createDoc({ name: "Kundmöte Acme", owner: people.dev });
  const acmeMeeting = (must(
    "acme meeting",
    await db
      .from("meetings")
      .insert({ org_id: company.id, started_by: devId, doc_id: doc.id, notes_tab_id: "t.0", status: "done", layout: "format", group_id: company.groups.dev, context_id: acme, started_at: new Date(Date.now() - 86_400_000).toISOString() })
      .select("id")
      .single(),
  ) as { id: string }).id;
  must("acme task", await db.from("note_items").insert({ meeting_id: acmeMeeting, id: "a1", section: "action", kind: "task", text: "Skicka offert till Acme", owner: "Utvecklaren", due: "fredag" }));
  // The page is about meetings: no Kunder tab; the old links land on Möten, for every level.
  await ceo.goto(`${company.url}?flik=kunder`);
  await expect(ceo).toHaveURL(new RegExp(`/orgs/${company.id}$`));
  await expect(ceo.getByRole("navigation", { name: "Organisationens vyer" }).getByRole("link", { name: "Kunder" })).toHaveCount(0);
  await ceo.goto(`/orgs/${company.id}/kund/${acme}`);
  await expect(ceo).toHaveURL(new RegExp(`/orgs/${company.id}$`));
  await expect(ceo.getByRole("heading", { name: "Acme", level: 1 })).toHaveCount(0);
  await expect(ceo.getByText("acme.se", { exact: true })).toHaveCount(0);
  await expectAccessible(ceo);
  // The cousin sees no meeting with the customer, and no customer page either.
  const { page: com } = await signedIn(people.com, company.url);
  await com.goto(`/orgs/${company.id}/kund/${acme}`);
  await expect(com).toHaveURL(new RegExp(`/orgs/${company.id}$`));
  await expect(com.getByText("Skicka offert till Acme")).toHaveCount(0);
  await expect(com.getByRole("heading", { name: "Acme", level: 1 })).toHaveCount(0);
  // The developer lands on Möten too: no customer page and no rename field.
  const { page: dev } = await signedIn(people.dev, company.url);
  await dev.goto(`/orgs/${company.id}/kund/${acme}`);
  await expect(dev).toHaveURL(new RegExp(`/orgs/${company.id}$`));
  await expect(dev.getByRole("heading", { name: "Acme", level: 1 })).toHaveCount(0);
  await expect(dev.getByLabel("Kundens namn")).toHaveCount(0);
  // Kept: the customer row and its meeting.
  expect((must("context", await db.from("contexts").select("id").eq("id", acme)) as { id: string }[]).length).toBe(1);
  expect((must("meeting", await db.from("meetings").select("context_id").eq("id", acmeMeeting).single()) as { context_id: string }).context_id).toBe(acme);
});

test("Företag: moving people in the tree takes the meeting away from who no longer sees it @phone", async ({ db, signedIn, newEmail }) => {
  test.setTimeout(180_000);
  const people = { dev: newEmail("utvecklare"), head: newEmail("kommchef"), com: newEmail("kommunikator") };
  const company = await seedCompany(db, people);
  const { page: dev } = await signedIn(people.dev, company.url);
  const { meetingId } = await devMeeting(dev, db, company, people);
  const { page: head } = await signedIn(people.head, company.url);
  await sees(head, company, meetingId, true);

  // The CEO moves the developer to Kim and takes the head out of the tree: the head no longer sees
  // the meeting (PR D: no Doc to take access away from; that reconcile is for older meetings' Docs).
  const { page: ceo } = await signedIn(ADMIN_EMAIL, "/hem");
  await treeAsList(ceo);
  const headId = await ensureUser(db, people.head);
  const devId2 = await ensureUser(db, people.dev);
  await ceo.goto(`${company.url}?flik=personer`);
  const devName = (must("dev", await db.from("people").select("name").eq("org_id", company.id).eq("member_user_id", devId2).single()) as { name: string }).name;
  await ceo.getByLabel(`${devName} rapporterar till`).selectOption(company.names.kim);
  await expect.poll(async () => (await db.from("people").select("group_id").eq("org_id", company.id).eq("member_user_id", devId2).single()).data?.group_id, { timeout: 15_000 }).toBe(company.groups.com);
  await ceo.getByLabel(`${company.names.head} rapporterar till`).selectOption("none");
  await expect.poll(async () => (await db.from("people").select("group_id").eq("org_id", company.id).eq("member_user_id", headId).single()).data?.group_id, { timeout: 15_000 }).toBeNull();
  await sees(head, company, meetingId, false);
});

test("Företag: a task from a CEO meeting waits for approval, then reaches its owner as the task only @phone", async ({ db, signedIn, newEmail }) => {
  test.setTimeout(180_000);
  // A fresh CEO and company of its own (the tree is built in the UI in the test above), so parallel
  // runs and retries never share an approver's list.
  const ceoEmail = newEmail("vd");
  const comEmail = newEmail("kommunikator");
  const [ceoId, comId] = await Promise.all([ensureUser(db, ceoEmail), ensureUser(db, comEmail)]);
  const companyId = must("company", await db.rpc("create_foretag", { p_user: ceoId, p_name: `Ledningsbolag ${Date.now().toString(36)}`, p_root_name: "Ledning", p_person_name: "Vera Vd" })) as string;
  const root = (must("root", await db.from("groups").select("id").eq("org_id", companyId).single()) as { id: string }).id;
  const comGroup = (must("com", await db.from("groups").insert({ org_id: companyId, name: "Kommunikation", parent_group_id: root }).select("id").single()) as { id: string }).id;
  must("member", await db.from("org_members").insert({ org_id: companyId, user_id: comId, role: "member" }));
  const comPerson = (must("person", await db.from("people").insert({ org_id: companyId, name: "Kim Kommunikatör", member_user_id: comId, group_id: comGroup }).select("id").single()) as { id: string }).id;
  const company = { id: companyId, groups: { root } };
  const people = { com: comEmail };
  const { page: ceo } = await signedIn(ceoEmail, "/hem");
  const doc = await fake.createDoc({ name: "Ledningsmöte", owner: ceoEmail });
  const meeting = (must(
    "ceo meeting",
    await db
      .from("meetings")
      .insert({ org_id: company.id, started_by: ceoId, doc_id: doc.id, notes_tab_id: "t.0", status: "done", group_id: company.groups.root, summary_state: "off" })
      .select("id")
      .single(),
  ) as { id: string }).id;
  must(
    "ceo notes",
    await db.from("note_items").insert([
      { meeting_id: meeting, id: "h1", section: "action", kind: "task", text: "Förbered nedskärningen i Kommunikation", owner_person_id: comPerson, due: "fredag" },
      { meeting_id: meeting, id: "h2", section: "decision", kind: "decision", text: "Hemligt ledningsbeslut" },
    ]),
  );
  // What the summary run does first for a Företag meeting.
  expect(must("handoffs", await db.rpc("create_task_handoffs", { p_meeting_id: meeting, p_owners: [{ item_id: "h1", person_id: comPerson }] }))).toBe(1);

  // Pending: the owner sees nothing yet.
  const { page: com } = await signedIn(people.com, "/hem");
  await expect(com.getByRole("heading", { name: "Mina uppgifter" })).toBeVisible();
  await expect(com.getByText(/nedskärningen/)).toHaveCount(0);

  // The CEO reviews the wording and sends it.
  await ceo.goto("/hem");
  const approvals = ceo.getByRole("region", { name: /Väntar på godkännande/ });
  await expect(approvals).toBeVisible();
  await expect(approvals.getByText("Till Kim Kommunikatör")).toBeVisible();
  await expectAccessible(ceo);
  await snap(ceo, "vantar-pa-godkannande");
  const text = approvals.getByLabel("Uppgiften som Kim Kommunikatör får se");
  await text.fill("Ta fram siffror för Kommunikation till fredag");
  await approvals.getByRole("button", { name: "Godkänn och skicka" }).click();
  // Sent: the list refreshes without it (nothing else waits).
  await expect(ceo.getByRole("region", { name: /Väntar på godkännande/ })).toHaveCount(0, { timeout: 15_000 });

  // The owner: the reviewed task, who gave it and when; no meeting title, link, notes or Doc.
  await com.reload();
  const task = com.getByRole("list", { name: /uppgifter/i }).getByRole("listitem").filter({ hasText: "Ta fram siffror för Kommunikation till fredag" });
  await expect(task).toBeVisible();
  await expect(task).toContainText("Från Vera Vd");
  await expect(task.locator("a")).toHaveCount(0);
  await expect(com.getByText(/nedskärningen|Hemligt ledningsbeslut|Ledningsmöte/)).toHaveCount(0);
  await expectAccessible(com);
  await snap(com, "mina-uppgifter-overlamnad");
  await com.goto(`/orgs/${company.id}/mote/${meeting}`);
  await expect(com.getByRole("heading", { name: "Här finns ingenting" })).toBeVisible();
});

test("Företag: the calendar event attaches only when the starter confirms it, with the colleagues they tick @phone", async ({ db, signedIn, newEmail }) => {
  test.setTimeout(180_000);
  // A company of its own: the CEO, the starter and two colleagues, all in Ledning.
  const [ceoEmail, starterEmail, lisaEmail, perEmail, danEmail] = [newEmail("vd"), newEmail("starter"), newEmail("lisa"), newEmail("per"), newEmail("dan")];
  const [ceoId, starterId, lisaId, perId, danId] = await Promise.all([ceoEmail, starterEmail, lisaEmail, perEmail, danEmail].map((e) => ensureUser(db, e)));
  const companyId = must("company", await db.rpc("create_foretag", { p_user: ceoId, p_name: `Kalenderbolag ${Date.now().toString(36)}`, p_root_name: "Ledning", p_person_name: "Vera Vd" })) as string;
  // The old Kunder switch on (0072): PR E ignores it, nothing customer-specific happens.
  must("customers on", await db.from("orgs").update({ customers_enabled: true }).eq("id", companyId));
  const root = (must("root", await db.from("groups").select("id").eq("org_id", companyId).single()) as { id: string }).id;
  must("members", await db.from("org_members").insert([starterId, lisaId, perId, danId].map((user_id) => ({ org_id: companyId, user_id, role: "member" }))));
  must(
    "people",
    await db.from("people").insert([
      { org_id: companyId, name: "Sam Startare", member_user_id: starterId, group_id: root },
      { org_id: companyId, name: "Lisa Lind", member_user_id: lisaId, group_id: root },
      { org_id: companyId, name: "Per Persson", member_user_id: perId, group_id: root },
      { org_id: companyId, name: "Dan Dahl", member_user_id: danId, group_id: root },
    ]),
  );

  // Happening now in the starter's own calendar: Lisa has accepted, Per hasn't answered, a customer guest.
  const event = {
    id: `ev${crypto.randomUUID().slice(0, 8)}`,
    summary: "Kundmöte Acme",
    start: new Date(Date.now() - 5 * 60_000).toISOString(),
    end: new Date(Date.now() + 55 * 60_000).toISOString(),
    attendees: [
      { email: starterEmail, displayName: "Sam", responseStatus: "accepted" },
      { email: lisaEmail, displayName: "Lisa", responseStatus: "accepted" },
      { email: perEmail, displayName: "Per", responseStatus: "needsAction" },
      { email: danEmail, displayName: "Dan", responseStatus: "declined" },
      { email: "anna@acme.se", displayName: "Anna på Acme", responseStatus: "accepted" },
    ],
  };
  await fake.calendar(starterEmail, { id: starterEmail, summary: "Jobb", primary: true }, [event]);
  const { page } = await signedIn(starterEmail, "/hem");
  // "Koppla kalender" (calendar.readonly), as the e2e login stands in for it.
  await page.goto(`/api/e2e/login?email=${encodeURIComponent(starterEmail)}&next=${encodeURIComponent(`/orgs/${companyId}`)}&kalender=1`);

  await page.goto(`/meetings/ny/${companyId}`);
  await expect(page.getByRole("heading", { name: "Innan ni börjar" })).toBeVisible();
  // Offered, never attached by itself.
  const link = page.getByRole("checkbox", { name: /Koppla till kalenderhändelsen ”Kundmöte Acme”/ });
  await expect(link).not.toBeChecked();
  await expect(page.getByRole("checkbox", { name: /Lisa Lind/ })).toHaveCount(0);
  await link.check();
  // The colleagues on the invite: the accepted one pre-ticked, the other not.
  await expect(page.getByRole("checkbox", { name: /Lisa Lind/ })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: /Per Persson/ })).not.toBeChecked();
  // Dan declined: shown as such and can't be ticked.
  await expect(page.getByRole("checkbox", { name: /Dan Dahl/ })).toBeDisabled();
  await expect(page.getByText("Tackade nej, räknas inte som deltagare")).toBeVisible();
  // Kunder is gone from the UI (PR E): the outside guests are never labelled a customer.
  await expect(page.getByText(/Kund: /)).toHaveCount(0);
  await expect(page.getByText(/Plus 1 deltagare du kryssat i/)).toBeVisible();
  await expectAccessible(page);
  await snap(page, "starta-mote-kalender");

  const consent = page.getByRole("checkbox", { name: "Alla i rummet vet att mötet spelas in och transkriberas, att ljudet sparas i upp till 90 dagar och att de kan be om paus" });
  await expect(async () => {
    await consent.check({ timeout: 2000 });
  }).toPass({ timeout: 30_000 });
  await page.getByRole("button", { name: "Starta mötet" }).click();
  await expect(page.getByRole("heading", { name: "Namnrunda" })).toBeVisible({ timeout: 30_000 });
  const meetingId = page.url().split("/").at(-1)!;

  // Only the starter and the ticked colleague attend; Per (on the invite, not ticked) doesn't.
  const attendees = must("attendees", await db.from("meeting_attendees").select("user_id, source").eq("meeting_id", meetingId)) as { user_id: string; source: string }[];
  expect(attendees.map((a) => `${a.user_id}:${a.source}`).sort()).toEqual([`${lisaId}:calendar`, `${starterId}:starter`].sort());
  const row = must("meeting", await db.from("meetings").select("context_id").eq("id", meetingId).single()) as { context_id: string | null };
  // Kunder is gone (PR E): the start links no customer, even with the old switch on, and makes none.
  expect(row.context_id).toBeNull();
  expect(must("customers", await db.from("contexts").select("id").eq("org_id", companyId).eq("domain", "acme.se"))).toEqual([]);
  must("end", await db.from("meetings").update({ status: "done" }).eq("id", meetingId));
});
