import { ADMIN_EMAIL } from "../env";
import { auditBorders, formatOffenders } from "../border-audit";
import { ensureUser, expect, expectAccessible, test } from "../fixtures";

// Kunder (0086, PR E): the org page is about meetings, so there is no Kunder tab, no grid on
// Översikt and no customer page (an old link lands on Möten); imported meetings show as Möten
// cards. The customer data stays; the edit API answers 410.
// Fictional data only.

const must = <T>(what: string, r: { data: T; error: { message: string } | null }): T => {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r.data;
};

test("Kunder: no tab, the imports are Möten cards; the old customer page lands on Möten and the data stays @phone", async ({ db, signedIn }, info) => {
  test.setTimeout(120_000);
  const admin = await ensureUser(db, ADMIN_EMAIL);
  const id = must("create", await db.rpc("create_foretag", { p_user: admin, p_name: `Rådgivning ${Date.now().toString(36)}`, p_root_name: "Ledning", p_person_name: "Admin Adminsson" })) as string;
  must("modules", await db.from("orgs").update({ customers_enabled: true }).eq("id", id));
  // Two imported meetings with Kvarnbacken Bageri, "Bara jag" (the admin's own tier).
  for (const [date, items] of [
    ["2026-10-01", [{ kind: "task", text: "Skicka ett skriftligt förslag till Gunnel", topic: null, owner: "Admin Adminsson", done: false }]],
    ["2026-11-05", [{ kind: "decision", text: "Fast pris per månad", topic: null, owner: null, done: null }]],
  ] as const) {
    const pid = must(
      "protocol",
      await db.rpc("save_history_protocol_as", {
        p_org_id: id,
        p_imported_by: admin,
        p_drive_file_id: `kvarn-${date}`,
        p_section: 0,
        p_sections: 1,
        p_meeting_date: date,
        p_date_from: "doc",
        p_items: items,
        p_audience: "me",
      }),
    ) as string;
    must("subject", await db.from("history_protocols").update({ subject: "Kvarnbacken Bageri" }).eq("id", pid));
  }

  // The page is about meetings (no Kunder tab): the old link lands on Möten, where the admin's own
  // ("Bara jag") imported meetings are cards, decisions first.
  const { page } = await signedIn(ADMIN_EMAIL, `/orgs/${id}?flik=kunder`);
  if (info.project.name === "desktop") await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page).toHaveURL(new RegExp(`/orgs/${id}$`));
  await expect(page.getByRole("navigation", { name: "Organisationens vyer" }).getByRole("link", { name: "Kunder" })).toHaveCount(0);
  const imported = page.getByRole("list", { name: "Möten" }).getByRole("article", { name: "Kvarnbacken Bageri" });
  await expect(imported).toHaveCount(2);
  await expect(imported.first()).toContainText("Fast pris per månad");
  await expect(imported.last()).toContainText("Admin: Skicka ett skriftligt förslag till Gunnel");
  // Only certain claims: never a status.
  await expect(page.getByText(/Försenat|Snart|Väntar på dig/)).toHaveCount(0);
  await expectAccessible(page);
  expect(formatOffenders("moten-import", await auditBorders(page))).toEqual([]);

  // The old Översikt link lands on Möten (the tab is gone): nothing points to Kunder there.
  await page.goto(`/orgs/${id}?flik=oversikt`);
  await expect(page).toHaveURL(new RegExp(`/orgs/${id}$`));
  await expect(page.getByRole("link", { name: /Kunder.*kund/ })).toHaveCount(0);
  // No customer grid either (PR E): the customer's name shows only on its two imported meetings'
  // cards in Möten. (Waits for those first: a count of 0 passed whenever it was checked before the
  // page had finished arriving.) The grid's intro text is gone from the app altogether, so a check
  // for it could never fail: the name count below is what proves no grid card shows.
  await expect(page.getByRole("list", { name: "Möten" }).getByRole("article", { name: "Kvarnbacken Bageri" })).toHaveCount(2);
  await expect(page.getByText("Kvarnbacken Bageri")).toHaveCount(2);

  // The old customer address lands on Möten (PR E): nothing customer-specific shows. The data stays.
  const cid = (must("customer", await db.from("contexts").insert({ org_id: id, name: "Kvarnbacken Bageri", tier: `user:${admin}` }).select("id").single()) as { id: string }).id;
  await page.goto(`/orgs/${id}/kund/${cid}`);
  await expect(page).toHaveURL(new RegExp(`/orgs/${id}$`));
  await expect(page.getByRole("heading", { name: "Kvarnbacken Bageri", level: 1 })).toHaveCount(0);
  await expect(page.getByText(/Ni har haft 2 möten med/)).toHaveCount(0);
  // Kept: the customer row and the imported meetings.
  expect((await db.from("contexts").select("id").eq("org_id", id)).data).toEqual([{ id: cid }]);
  await expect(page.getByRole("list", { name: "Möten" }).getByRole("article", { name: "Kvarnbacken Bageri" })).toHaveCount(2);
});

test("Kunder: the old page and the edit API are gone for everyone; the data stays", async ({ db, signedIn, newEmail }) => {
  test.setTimeout(90_000);
  const admin = await ensureUser(db, ADMIN_EMAIL);
  const id = must("create", await db.rpc("create_foretag", { p_user: admin, p_name: `Byrå ${Date.now().toString(36)}`, p_root_name: "Ledning", p_person_name: "Admin Adminsson" })) as string;
  must("modules", await db.from("orgs").update({ customers_enabled: true }).eq("id", id));
  const memberEmail = newEmail("kundmedlem");
  const member = await ensureUser(db, memberEmail);
  must("join", await db.from("org_members").insert({ org_id: id, user_id: member, role: "member" }));
  const priv = (must("private customer", await db.from("contexts").insert({ org_id: id, name: "Hemlig Kund", tier: `user:${admin}` }).select("id").single()) as { id: string }).id;

  // A member can't read it, not even by its address: the old page lands on Möten; the edit API is gone (410).
  const { page: m } = await signedIn(memberEmail, `/orgs/${id}/kund/${priv}`);
  await expect(m).toHaveURL(new RegExp(`/orgs/${id}$`));
  await expect(m.getByText("Hemlig Kund")).toHaveCount(0);
  expect((await m.request.patch(`/api/orgs/${id}/customers/${priv}`, { data: { website: "exempel.example" } })).status()).toBe(410);

  // The admin's old page lands on Möten too; the edit API is gone (410) and changes nothing.
  const { page } = await signedIn(ADMIN_EMAIL, `/orgs/${id}/kund/${priv}`);
  await expect(page).toHaveURL(new RegExp(`/orgs/${id}$`));
  await expect(page.getByRole("heading", { name: "Hemlig Kund", level: 1 })).toHaveCount(0);
  expect((await page.request.patch(`/api/orgs/${id}/customers/${priv}`, { data: { website: "https://www.hemlig-kund.example/om" } })).status()).toBe(410);
  expect((await page.request.post(`/api/orgs/${id}/customers/done`, { data: {} })).status()).toBe(410);
  // The data stays as it was.
  expect((await db.from("contexts").select("name, website").eq("id", priv).single()).data).toEqual({ name: "Hemlig Kund", website: null });
});
