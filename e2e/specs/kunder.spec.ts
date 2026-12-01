import { ADMIN_EMAIL } from "../env";
import { auditBorders, formatOffenders } from "../border-audit";
import { ensureUser, expect, expectAccessible, test } from "../fixtures";

// Kunder, one calm customer view (0086): a company's imported notes about a customer make it a
// customer at once (no "0 kunder" while there are briefs), one card holds only the monogram, the
// name, a short description, ONE dated fact and the last meeting's day. The card opens the
// customer; "Gjort" on a promise hides it at once and for good. Översikt only points to Kunder.
// Fictional data only (the fake Claude answers the briefs, e2e/fakes/claude.ts).

const must = <T>(what: string, r: { data: T; error: { message: string } | null }): T => {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r.data;
};

test("Kunder: imported notes make a customer card; it opens the customer; Gjort hides the promise @phone", async ({ db, signedIn }, info) => {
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

  const { page } = await signedIn(ADMIN_EMAIL, `/orgs/${id}?flik=kunder`);
  if (info.project.name === "desktop") await page.setViewportSize({ width: 1440, height: 900 });
  // The briefs are built on open; the card arrives with its one dated line and the last meeting.
  const card = page.getByRole("link", { name: /Kvarnbacken Bageri/ });
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card).toContainText("Kund i testet");
  await expect(card).toContainText(/1 okt(?: 2026)?: Du lovade: Skicka ett skriftligt förslag till Gunnel/);
  await expect(card).toContainText(/Senast 5 nov/);
  // Only certain claims: never a status.
  await expect(page.getByText(/Försenat|Snart|Väntar på dig/)).toHaveCount(0);
  await expectAccessible(page);
  expect(formatOffenders("kunder", await auditBorders(page))).toEqual([]);
  // The customer record exists (one concept: the briefs' subject is a customer), private to the admin.
  await expect.poll(async () => (await db.from("contexts").select("name, tier").eq("org_id", id)).data).toEqual([{ name: "Kvarnbacken Bageri", tier: `user:${admin}` }]);

  // Översikt points to Kunder: one customer, never "0".
  await page.goto(`/orgs/${id}?flik=oversikt`);
  await expect(page.getByRole("link", { name: /Kunder.*1 kund/ })).toBeVisible();

  // The card opens the customer: the brief, the dated fact with Gjort, both meetings.
  await page.goto(`/orgs/${id}?flik=kunder`);
  await page.getByRole("link", { name: /Kvarnbacken Bageri/ }).click();
  await expect(page.getByRole("heading", { name: "Kvarnbacken Bageri", level: 1 })).toBeVisible();
  await expect(page.getByText("Ni har haft 2 möten med Kvarnbacken Bageri.")).toBeVisible();
  // Möten: one line per meeting (date · title), nothing repeated.
  await expect(page.getByText("Beslut: Fast pris per månad")).toHaveCount(0);
  await expectAccessible(page);
  expect(formatOffenders("kund", await auditBorders(page))).toEqual([]);
  await page.getByRole("button", { name: /Markera som gjort: Du lovade: Skicka ett skriftligt förslag/ }).click();
  await expect(page.getByText("Markerat som gjort.")).toBeVisible();
  await expect(page.getByRole("button", { name: /Markera som gjort/ })).toHaveCount(0);
  await expect.poll(async () => (await db.from("customer_done").select("tier").eq("org_id", id)).data).toEqual([{ tier: `user:${admin}` }]);
  // For good: after a reload the promise is gone from the customer and from the card.
  await page.reload();
  await expect(page.getByRole("heading", { name: "Kvarnbacken Bageri", level: 1 })).toBeVisible();
  await expect(page.getByRole("button", { name: /Markera som gjort/ })).toHaveCount(0);
  // Gjort never blanks the rest: the brief is still shown, not held back for a rebuild.
  await expect(page.getByText("Ni har haft 2 möten med Kvarnbacken Bageri.")).toBeVisible();
  await page.goto(`/orgs/${id}?flik=kunder`);
  await expect(page.getByRole("link", { name: /Kvarnbacken Bageri/ })).toContainText(/Senast 5 nov/);
  await expect(page.getByText("Uppdaterar …")).toHaveCount(0);
});

test("Kunder: the website is the customer's own; an admin sets it; a member never sees an admin's private customer", async ({ db, signedIn, newEmail }) => {
  test.setTimeout(90_000);
  const admin = await ensureUser(db, ADMIN_EMAIL);
  const id = must("create", await db.rpc("create_foretag", { p_user: admin, p_name: `Byrå ${Date.now().toString(36)}`, p_root_name: "Ledning", p_person_name: "Admin Adminsson" })) as string;
  must("modules", await db.from("orgs").update({ customers_enabled: true }).eq("id", id));
  const memberEmail = newEmail("kundmedlem");
  const member = await ensureUser(db, memberEmail);
  must("join", await db.from("org_members").insert({ org_id: id, user_id: member, role: "member" }));
  const priv = (must("private customer", await db.from("contexts").insert({ org_id: id, name: "Hemlig Kund", tier: `user:${admin}` }).select("id").single()) as { id: string }).id;

  // A member can't read it, not even by its address.
  const { page: m } = await signedIn(memberEmail, `/orgs/${id}/kund/${priv}`);
  await expect(m.getByRole("heading", { name: "Här finns ingenting" })).toBeVisible();
  expect((await m.request.patch(`/api/orgs/${id}/customers/${priv}`, { data: { website: "exempel.example" } })).status()).toBe(404);

  // The admin sets the website (a host name; anything else is refused); no icon on a site without one: the monogram stays.
  const { page } = await signedIn(ADMIN_EMAIL, `/orgs/${id}/kund/${priv}`);
  await expect(page.getByRole("heading", { name: "Hemlig Kund", level: 1 })).toBeVisible();
  expect((await page.request.patch(`/api/orgs/${id}/customers/${priv}`, { data: { website: "http://10.0.0.1:8080/x" } })).status()).toBe(400);
  await page.getByLabel("Kundens webbplats").fill("https://www.hemlig-kund.example/om");
  await page.getByRole("button", { name: "Spara" }).nth(1).click();
  await expect(page.getByText("Sparat.")).toBeVisible();
  await expect.poll(async () => (await db.from("contexts").select("website, logo_at").eq("id", priv).single()).data).toEqual({ website: "hemlig-kund.example", logo_at: null });
  await expect(page.getByText("hemlig-kund.example")).toBeVisible();
});
