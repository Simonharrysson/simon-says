import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { adminClient, createTestUser, hasLocalSupabase, type TestUser } from "@/test/local-supabase";
import { createOrg } from "@/lib/db/orgs";

// 0100: "Vem ser vilka möten?" as a setting. Every new org is a förening ("Alla ser alla möten");
// set_org_foretag turns one into a Företag (the "(test)" choice): service role only (the app checks
// the allow-list), an admin of the org only, one way, nothing deleted, and it never widens who sees
// a meeting. Fictional data.

const must = <T>(what: string, r: { data: T; error: { message: string } | null }): T => {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r.data;
};

type Name = "anna" | "erik" | "jonas" | "olle";
const NAMES: Name[] = ["anna", "erik", "jonas", "olle"];

describe.skipIf(!hasLocalSupabase)("Vem ser vilka möten? (0100)", () => {
  const u = {} as Record<Name, TestUser>;
  const db = () => adminClient();

  beforeAll(async () => {
    const users = await Promise.all(NAMES.map((n) => createTestUser(`access-${n}`)));
    NAMES.forEach((n, i) => (u[n] = users[i]));
  });

  async function meeting(orgId: string, startedBy: TestUser, groupId: string | null, opts: { private?: boolean } = {}): Promise<string> {
    return (
      must(
        "meeting",
        await db()
          .from("meetings")
          .insert({ org_id: orgId, started_by: startedBy.id, doc_id: `doc-${randomUUID()}`, notes_tab_id: "t.0", status: "done", ended_at: new Date().toISOString(), group_id: groupId, private: opts.private ?? false })
          .select("id")
          .single(),
      ) as { id: string }
    ).id;
  }
  const canSee = async (n: Name, id: string) => ((await u[n].db.from("meetings").select("id").eq("id", id)).data ?? []).length === 1;
  const kind = async (id: string) => must("org", await db().from("orgs").select("kind, groups_enabled").eq("id", id).single()) as { kind: string; groups_enabled: boolean };
  const toForetag = (user: string, orgId: string) => db().rpc("set_org_foretag", { p_user: user, p_org_id: orgId, p_root_name: "Ledning" });

  /** Anna admin; Erik a member with an admin-linked name, Jonas a member who claimed his own name, Olle a member with none. */
  async function forening(label: string) {
    const r = await createOrg(u.anna.db, `${label} ${randomUUID().slice(0, 4)}`);
    if (!r.ok) throw new Error("org");
    must("members", await db().from("org_members").insert(["erik", "jonas", "olle"].map((n) => ({ org_id: r.id, user_id: u[n as Name].id, role: "member" }))));
    must(
      "people",
      await db().from("people").insert([
        { org_id: r.id, name: "Anna", member_user_id: u.anna.id },
        { org_id: r.id, name: "Erik", member_user_id: u.erik.id },
        { org_id: r.id, name: "Jonas", member_user_id: u.jonas.id, self_linked_at: new Date().toISOString() },
      ]),
    );
    return r.id;
  }

  it("a new org is a förening with everyone seeing every meeting", async () => {
    const r = await createOrg(u.anna.db, "Ny förening");
    if (!r.ok) throw new Error("org");
    expect(await kind(r.id)).toEqual({ kind: "forening", groups_enabled: false });
  });

  it("only the service role reaches it, and only for an admin of the org", async () => {
    const id = await forening("Spärrad");
    // Signed-in clients can't call it at all (the allow-list lives in the app), an admin neither.
    expect((await u.anna.db.rpc("set_org_foretag", { p_user: u.anna.id, p_org_id: id, p_root_name: "Ledning" })).error).not.toBeNull();
    expect((await u.erik.db.rpc("set_org_foretag", { p_user: u.erik.id, p_org_id: id, p_root_name: "Ledning" })).error).not.toBeNull();
    // A member, or someone outside the org, through the service role: refused.
    expect(must("member", await toForetag(u.erik.id, id))).toBe(false);
    expect(must("outsider", await toForetag(randomUUID(), id))).toBe(false);
    expect(await kind(id)).toEqual({ kind: "forening", groups_enabled: false });
  });

  it("one way: a Företag and a Privat space are refused", async () => {
    const ftg = must("ftg", await db().rpc("create_foretag", { p_user: u.anna.id, p_name: "Redan AB", p_root_name: "VD", p_person_name: "Anna" })) as string;
    expect(must("again", await toForetag(u.anna.id, ftg))).toBe(false);
    const made = await db().from("orgs").insert({ name: "Privat", kind: "privat", created_by: u.olle.id }).select("id").single();
    const priv = made.data?.id ?? (must("privat", await db().from("orgs").select("id").eq("created_by", u.olle.id).eq("kind", "privat").single()) as { id: string }).id;
    expect(must("privat", await toForetag(u.olle.id, priv))).toBe(false);
  });

  describe("from Alla ser alla möten to a Företag", () => {
    let id: string;
    const m = { whole: "", group: "", priv: "", olles: "" };

    beforeAll(async () => {
      id = await forening("Blivande AB");
      const grp = (must("g", await db().from("groups").insert({ org_id: id, name: "Gamla gruppen" }).select("id").single()) as { id: string }).id;
      // The old group is archived: everyone is placed in a fresh top group.
      must("archive", await db().from("groups").update({ archived_at: new Date().toISOString() }).eq("id", grp));
      m.whole = await meeting(id, u.anna, null);
      m.group = await meeting(id, u.anna, grp);
      m.priv = await meeting(id, u.anna, null, { private: true });
      m.olles = await meeting(id, u.olle, null);
    });

    it("before: every member sees every non-private meeting", async () => {
      for (const n of ["erik", "jonas", "olle"] as Name[]) {
        expect(await canSee(n, m.whole), `${n} whole`).toBe(true);
        expect(await canSee(n, m.priv), `${n} priv`).toBe(false);
      }
    });

    it("the switch: kind, the tree on, a top group; admin-linked names placed in it; nothing deleted", async () => {
      const before = (await db().from("meetings").select("id").eq("org_id", id)).data?.length;
      expect(must("switch", await toForetag(u.anna.id, id))).toBe(true);
      expect(await kind(id)).toEqual({ kind: "foretag", groups_enabled: true });
      // A Företag's creation defaults (create_foretag): suggest-only tasks, the summary to its viewers.
      expect(must("defaults", await db().from("orgs").select("require_task_fields, summary_mode").eq("id", id).single())).toEqual({ require_task_fields: false, summary_mode: "all" });
      const root = must("root", await db().from("groups").select("id, name").eq("org_id", id).is("archived_at", null).is("parent_group_id", null)) as { id: string; name: string }[];
      expect(root).toHaveLength(1);
      expect(root[0].name).toBe("Ledning");
      const people = must("people", await db().from("people").select("name, group_id").eq("org_id", id).order("name")) as { name: string; group_id: string | null }[];
      expect(people).toEqual([
        { name: "Anna", group_id: root[0].id },
        { name: "Erik", group_id: root[0].id },
        // A name a member claimed themself waits for an admin (as set_org_groups does).
        { name: "Jonas", group_id: null },
      ]);
      expect((await db().from("meetings").select("id").eq("org_id", id)).data?.length).toBe(before);
      // Who sees what is reconciled (Doc shares, held tasks).
      expect((await db().from("foretag_reconcile_queue").select("org_id").eq("org_id", id)).data).toEqual([{ org_id: id }]);
    });

    it("after: only narrower; the unplaced see their own; a Privat möte stays private", async () => {
      expect(await canSee("erik", m.whole)).toBe(true);
      expect(await canSee("jonas", m.whole)).toBe(false);
      expect(await canSee("olle", m.whole)).toBe(false);
      expect(await canSee("olle", m.olles)).toBe(true);
      for (const n of ["erik", "jonas", "olle"] as Name[]) expect(await canSee(n, m.priv), `${n} priv`).toBe(false);
      expect(await canSee("anna", m.priv)).toBe(true);
      expect(await canSee("anna", m.group)).toBe(true);
    });

    it("after: guests are a förening's only, and it can't go back", async () => {
      expect(must("again", await toForetag(u.anna.id, id))).toBe(false);
      expect((await u.anna.db.from("orgs").update({ kind: "forening" }).eq("id", id)).error).not.toBeNull();
      expect((await kind(id)).kind).toBe("foretag");
    });
  });

  it("from Var och en ser sin grupps möten: the tree it had stays, nobody sees more", async () => {
    const id = await forening("Grupperad");
    expect(must("on", await u.anna.db.rpc("set_org_groups", { p_org_id: id, p_on: true, p_root_name: "Styrelsen" }))).toBe(true);
    const root = (must("root", await db().from("groups").select("id").eq("org_id", id).is("parent_group_id", null).single()) as { id: string }).id;
    const sub = (must("sub", await db().from("groups").insert({ org_id: id, name: "Sektionen", parent_group_id: root }).select("id").single()) as { id: string }).id;
    must("place", await db().from("people").update({ group_id: sub }).eq("org_id", id).eq("member_user_id", u.erik.id));
    const top = await meeting(id, u.anna, root);
    const seen = { erik: await canSee("erik", top), olle: await canSee("olle", top) };
    expect(must("switch", await toForetag(u.anna.id, id))).toBe(true);
    expect(await kind(id)).toEqual({ kind: "foretag", groups_enabled: true });
    // Erik keeps his place under the top group; the top's meeting stays out of his reach.
    expect(must("erik", await db().from("people").select("group_id").eq("org_id", id).eq("member_user_id", u.erik.id).single())).toEqual({ group_id: sub });
    expect(await canSee("erik", top)).toBe(seen.erik);
    expect(await canSee("olle", top)).toBe(seen.olle);
  });

  it("narrower: share links on meetings their creator no longer sees stop working; the rest stay", async () => {
    const id = await forening("Delad");
    const whole = await meeting(id, u.anna, null);
    const olles = await meeting(id, u.olle, null);
    const hash = () => randomUUID().replace(/-/g, "").repeat(2);
    const link = async (meetingId: string, by: TestUser) =>
      (must("link", await db().from("meeting_share_links").insert({ meeting_id: meetingId, token_hash: hash(), created_by: by.id }).select("id").single()) as { id: string }).id;
    // Olle (no name in the list) shared Anna's meeting and his own.
    const lost = await link(whole, u.olle);
    const own = await link(olles, u.olle);
    const live = async (linkId: string) => (must("l", await db().from("meeting_share_links").select("revoked_at").eq("id", linkId).single()) as { revoked_at: string | null }).revoked_at === null;
    // One live link per meeting: Erik's on a second meeting of Anna's.
    const annas = await meeting(id, u.anna, null);
    const eriks = await link(annas, u.erik);
    // Nothing changes while everyone still sees everything.
    expect(must("none", await db().rpc("revoke_unseen_share_links", { p_org_id: id }))).toBe(0);
    expect(must("switch", await toForetag(u.anna.id, id))).toBe(true);
    expect(must("revoke", await db().rpc("revoke_unseen_share_links", { p_org_id: id }))).toBe(1);
    expect(await live(lost)).toBe(false);
    // His own meeting he still sees; Erik (placed at the top) still sees Anna's.
    expect(await live(own)).toBe(true);
    expect(await live(eriks)).toBe(true);
    // A revoked link forgets its token.
    expect(must("enc", await db().from("meeting_share_links").select("token_enc").eq("id", lost).single())).toEqual({ token_enc: null });
    // Signed-in clients can't call it.
    expect((await u.anna.db.rpc("revoke_unseen_share_links", { p_org_id: id })).error).not.toBeNull();
  });
});
