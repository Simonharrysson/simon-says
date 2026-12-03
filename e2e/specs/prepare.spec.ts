import { expect, expectAccessible, fake, seedMeeting, test } from "../fixtures";

// Förbered möte wrote the agenda into a Google Doc. Since PR D (spec 2026-12-02: the protocol lives
// in Simon Says, Google only as an optional export) no org writes one: the page says so and offers
// Starta instead, the API refuses (409 needs_drive) for a stale page, and no agenda Doc appears.

test("Förbered möte: no agenda Doc for any org; the page offers Starta instead @phone", async ({ page, seedOrg, db }) => {
  const org = await seedOrg({ people: ["Anna Berg"] });
  await seedMeeting(db, org, { daysAgo: 7, items: [{ section: "action", text: "Boka lokal till hackathonet", owner: "Anna Berg" }] });

  await page.goto(`${org.url}/forbered`);
  await expect(page.getByRole("button", { name: "Ta fram dagordningen" })).toHaveCount(0);
  await expect(page.locator(`a[href="/meetings/ny/${org.id}"]`)).toBeVisible();
  await expectAccessible(page);

  // A stale page's request: refused before anything is written.
  const draft = await page.request.get(`/api/orgs/${org.id}/prepare?typ=veckomote`);
  expect(draft.status()).toBe(409);
  expect((await draft.json()).error).toBe("needs_drive");
  const create = await page.request.post(`/api/orgs/${org.id}/prepare`, { data: { type: "veckomote", items: [{ label: "Rekrytering", on: true }] } });
  expect(create.status()).toBe(409);
  expect(await fake.files(`Dagordning – ${org.name}`)).toHaveLength(0);
  const { data: rows } = await db.from("prepared_agendas").select("id").eq("org_id", org.id);
  expect(rows ?? []).toHaveLength(0);
});
