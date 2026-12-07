import { randomUUID } from "node:crypto";
import { ensureUser, expect, test } from "../fixtures";

// A förening's creator who left, or was removed (0107): the org page is a 404 for them, like for
// any outsider, and none of the förening's data (its name, the members' addresses, the invite
// link) reaches the HTML or the RSC payload, on any tab. Fictional data.

test("a creator who is no longer a member gets nothing from the org page", async ({ db, newEmail, signedIn }) => {
  const creator = newEmail("skapare");
  const heir = newEmail("arvtagare");
  const [creatorId, heirId] = await Promise.all([ensureUser(db, creator), ensureUser(db, heir)]);
  const name = `Lämnad förening ${randomUUID().slice(0, 6)}`;
  // Made in the creator's name: the trigger makes them its admin, as an app-created förening.
  const { data: org, error } = await db.from("orgs").insert({ name, created_by: creatorId }).select("id, invite_code").single();
  expect(error).toBeNull();
  const orgId = org!.id as string;
  expect((await db.from("org_members").insert({ org_id: orgId, user_id: heirId, role: "admin" })).error).toBeNull();
  // The creator is out (left or removed: the same row gone; tests/db/creator-access covers both paths).
  expect((await db.from("org_members").delete().eq("org_id", orgId).eq("user_id", creatorId)).error).toBeNull();

  const { page, context } = await signedIn(creator, `/orgs/${orgId}`);
  // Soft: one run lists every field that leaks, per tab, before the 404 check below.
  for (const tab of ["", "?flik=personer", "?flik=installningar"]) {
    const url = `/orgs/${orgId}${tab}`;
    // The HTML carries the page's flight (RSC) data inline; the RSC request is checked too.
    for (const headers of [{}, { RSC: "1" }] as Record<string, string>[]) {
      const body = await (await context.request.get(url, { headers })).text();
      const where = `${url} ${JSON.stringify(headers)}`;
      expect.soft(body, `org name in ${where}`).not.toContain(name);
      expect.soft(body, `member e-mail in ${where}`).not.toContain(heir);
      expect.soft(body, `invite code in ${where}`).not.toContain(org!.invite_code as string);
    }
  }
  await expect(page.getByRole("heading", { name: "Här finns ingenting" })).toBeVisible();
  await expect(page.getByText(name)).toHaveCount(0);
});
