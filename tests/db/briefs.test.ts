import { beforeAll, describe, expect, it } from "vitest";
import { adminClient, createTestUser, hasLocalSupabase, type TestUser } from "@/test/local-supabase";
import { loadImportedHistory, saveImportedProtocol, setProtocolSubject } from "@/lib/history/store";
import { loadStoredBriefs, saveBriefs } from "@/lib/history/briefs-store";
import { createOrg, joinOrg } from "@/lib/db/orgs";

// Briefs (0082) against the local stack: the subject column, per-viewer briefs, the claim. Fictional data only.

describe.skipIf(!hasLocalSupabase)("briefs (0082)", () => {
  let admin: TestUser;
  let member: TestUser;
  let outsider: TestUser;
  let orgId: string;

  beforeAll(async () => {
    [admin, member, outsider] = await Promise.all([createTestUser("badmin"), createTestUser("bmember"), createTestUser("boutsider")]);
    const r = await createOrg(admin.db, "Lindgren Rådgivning");
    if (!r.ok) throw new Error("org setup failed");
    orgId = r.id;
    const { data } = await adminClient().from("orgs").select("invite_code").eq("id", orgId).single();
    expect(await joinOrg(member.db, data!.invite_code as string)).toBe(orgId);
  });

  it("subject: admins set it, members cannot, it reads back with the protocol", async () => {
    const saved = await saveImportedProtocol(admin.db, {
      orgId,
      driveFileId: "doc-kvarnaaaaa",
      date: "2026-10-07",
      section: 0,
      sections: 1,
      dateFrom: "doc",
      items: [{ kind: "task", text: "Maja skickar en mall", topic: null, owner: "Maja Lindgren", done: false }],
    });
    if (!saved.ok) throw new Error(saved.message);
    const denied = await member.db.rpc("set_history_protocol_subject", { p_org_id: orgId, p_protocol_id: saved.id, p_subject: "X" });
    expect(denied.error?.code).toBe("42501");
    await setProtocolSubject(admin.db, orgId, saved.id, "Bergvik Cykel");
    const h = await loadImportedHistory(member.db, orgId);
    expect(h[0]).toMatchObject({ id: saved.id, subject: "Bergvik Cykel" });
    expect(h[0].items[0]).toMatchObject({ owner: "Maja Lindgren" });
  });

  it("briefs: each viewer reads only their own; outsiders cannot save; the claim limits builds", async () => {
    const brief = (s: string) => [{ subject: s, description: null, brief: "x", urgency: "later", next: null, watch: [], meetings: [] }];
    expect(await saveBriefs(member.db, orgId, "basis-member-1", brief("Medlemmens") as never)).toBe(true);
    expect(await saveBriefs(admin.db, orgId, "basis-admin-1", brief("Adminens") as never)).toBe(true);
    expect(await saveBriefs(outsider.db, orgId, "basis-out-1", brief("Utanför") as never)).toBe(false);

    expect((await loadStoredBriefs(member.db, orgId, member.id))?.briefs[0].subject).toBe("Medlemmens");
    // Another user's row is invisible, even to an admin.
    expect(await loadStoredBriefs(admin.db, orgId, member.id)).toBeNull();
    expect(await loadStoredBriefs(outsider.db, orgId, member.id)).toBeNull();
    expect((await member.db.from("history_briefs").insert({ org_id: orgId, user_id: member.id, basis: "direct-basis", briefs: [] })).error).not.toBeNull();

    expect((await member.db.rpc("claim_history_brief", { p_org_id: orgId })).data).toBe(true);
    // A second build within 2 minutes is refused.
    expect((await member.db.rpc("claim_history_brief", { p_org_id: orgId })).data).toBe(false);
    expect((await outsider.db.rpc("claim_history_brief", { p_org_id: orgId })).error?.code).toBe("42501");
  });
});
