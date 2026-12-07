import { beforeAll, describe, expect, it } from "vitest";
import { adminClient, createTestUser, hasLocalSupabase, type TestUser } from "@/test/local-supabase";
import { createOrg, getOrg, joinOrg, leaveOrg, listMyOrgs, removeMember, rotateInviteCode, setMemberRole } from "@/lib/db/orgs";

// A förening's creator who left, or was removed, is an outsider like anyone else: orgs_select
// (0002) let `created_by = auth.uid()` read the row forever, invite code and settings included,
// and the org page trusted "the row is readable" as membership. 0107 keeps the creator's read
// only inside the creating transaction (`insert ... returning`). Fictional data.

async function inviteCode(orgId: string): Promise<string> {
  const { data } = await adminClient().from("orgs").select("invite_code").eq("id", orgId).single();
  return data!.invite_code as string;
}

describe.skipIf(!hasLocalSupabase)("a creator who is no longer a member", () => {
  let creator: TestUser;
  let heir: TestUser;

  beforeAll(async () => {
    [creator, heir] = await Promise.all([createTestUser("creator"), createTestUser("heir")]);
  });

  /** The creator's förening, handed over to `heir` (admin), the creator then out by `how`. */
  async function handedOver(how: "left" | "removed"): Promise<{ orgId: string; code: string }> {
    const r = await createOrg(creator.db, `Överlämnad ${how}`);
    if (!r.ok) throw new Error("org");
    expect(await joinOrg(heir.db, await inviteCode(r.id))).toBe(r.id);
    expect(await setMemberRole(creator.db, r.id, heir.id, "admin")).toBe("ok");
    if (how === "left") expect(await leaveOrg(creator.db, r.id)).toBe("removed");
    else expect(await removeMember(heir.db, r.id, creator.id)).toBe("removed");
    // The new admin closes the old link, as anyone would after a removal.
    const code = await rotateInviteCode(heir.db, r.id);
    return { orgId: r.id, code };
  }

  for (const how of ["left", "removed"] as const) {
    it(`${how}: the org row, its invite code and settings are hidden from the old creator`, async () => {
      const { orgId, code } = await handedOver(how);
      const { data, error } = await creator.db.from("orgs").select("id, name, invite_code").eq("id", orgId);
      expect(error).toBeNull();
      expect(data).toEqual([]);
      expect(await getOrg(creator.db, orgId)).toBeNull();
      // Not in their list either, and the new code never reached them.
      expect((await listMyOrgs(creator.db)).map((o) => o.id)).not.toContain(orgId);
      const { data: byCode } = await creator.db.from("orgs").select("id").eq("invite_code", code);
      expect(byCode).toEqual([]);
      // The member still reads it.
      expect((await getOrg(heir.db, orgId))?.invite_code).toBe(code);
    });
  }

  it("creating an org still reads the new row back (insert ... returning) and makes the creator its admin", async () => {
    const someone = await createTestUser("fresh-creator");
    const r = await createOrg(someone.db, "Nystartad förening");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const org = await getOrg(someone.db, r.id);
    expect(org?.id).toBe(r.id);
    const { data: role } = await someone.db.from("org_members").select("role").eq("org_id", r.id).eq("user_id", someone.id).single();
    expect(role?.role).toBe("admin");
  });

  it("someone else's org with created_by set to them never shows (the creator column alone grants nothing)", async () => {
    // A row the service role made in the user's name, the creator then out of it:
    // the creator clause only covers the creating statement, never a later read.
    const admin = adminClient();
    const { data: org, error } = await admin.from("orgs").insert({ name: "Annans förening", created_by: creator.id }).select("id").single();
    expect(error).toBeNull();
    // Another admin first: the last admin's row can't go (keep_org_admin, 0031).
    expect((await admin.from("org_members").insert({ org_id: org!.id, user_id: heir.id, role: "admin" })).error).toBeNull();
    expect((await admin.from("org_members").delete().eq("org_id", org!.id).eq("user_id", creator.id)).error).toBeNull();
    expect(await getOrg(creator.db, org!.id as string)).toBeNull();
  });
});
