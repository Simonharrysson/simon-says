import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { adminClient, createTestUser, hasLocalSupabase, type TestUser } from "@/test/local-supabase";
import { createOrg } from "@/lib/db/orgs";

// 0072 (Organisationer): one concept, kind = wording + default modules. Against the real schema:
// the defaults keep today's behaviour, guests stay impossible in a Företag whatever its switch says
// (no DPA yet) and in "annat", turning the tree off never opens a group's or a Privat möte, and
// customers are a switch with the Företag's rules everywhere. Fictional data.

const must = <T>(what: string, r: { data: T; error: { message: string } | null }): T => {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r.data;
};

type Name = "anna" | "erik" | "jonas" | "maja" | "olle" | "guest";
const NAMES: Name[] = ["anna", "erik", "jonas", "maja", "olle", "guest"];

describe.skipIf(!hasLocalSupabase)("organisationer: modules (0072)", () => {
  const u = {} as Record<Name, TestUser>;
  const db = () => adminClient();

  beforeAll(async () => {
    const users = await Promise.all(NAMES.map((n) => createTestUser(`mod-${n}`)));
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
  const org = async (id: string) =>
    must("org", await db().from("orgs").select("kind, groups_enabled, customers_enabled, stadgar_enabled").eq("id", id).single()) as {
      kind: string;
      groups_enabled: boolean;
      customers_enabled: boolean;
      stadgar_enabled: boolean;
    };

  describe("defaults (presetFor) and the backfill", () => {
    it("a förening: no tree, no customers, stadgar on (as before)", async () => {
      const r = await createOrg(u.anna.db, "Förinställd förening");
      if (!r.ok) throw new Error("org");
      expect(await org(r.id)).toEqual({ kind: "forening", groups_enabled: false, customers_enabled: false, stadgar_enabled: true });
    });

    it("a new Företag (deployed v1's create_foretag too): the tree on, customers off (existing ones were backfilled on)", async () => {
      const id = must("ftg", await db().rpc("create_foretag", { p_user: u.anna.id, p_name: "Förinställt AB", p_root_name: "VD", p_person_name: "Anna" })) as string;
      expect(await org(id)).toMatchObject({ kind: "foretag", groups_enabled: true, customers_enabled: false });
      expect(must("tree", await u.anna.db.rpc("org_has_tree", { p_org_id: id }))).toBe(true);
    });

    it("annat: created by any signed-in user, the tree on, the creator admin and placed at the top", async () => {
      const id = must("annat", await u.olle.db.rpc("create_annat", { p_name: "Bokcirkeln", p_root_name: "Alla", p_person_name: "Olle" })) as string;
      expect(await org(id)).toMatchObject({ kind: "annat", groups_enabled: true, customers_enabled: false });
      expect(must("role", await db().from("org_members").select("role").eq("org_id", id).eq("user_id", u.olle.id).single())).toEqual({ role: "admin" });
      const person = must("person", await db().from("people").select("group_id").eq("org_id", id).eq("member_user_id", u.olle.id).single()) as { group_id: string | null };
      expect(person.group_id).not.toBeNull();
      expect((await u.olle.db.rpc("create_annat", { p_name: " ", p_root_name: null, p_person_name: null })).data).toBeNull();
    });

    it("kind is still not client-writable (the DPA gate can't be dodged by renaming a kind)", async () => {
      const r = await createOrg(u.anna.db, "Försöker byta");
      if (!r.ok) throw new Error("org");
      expect((await u.anna.db.from("orgs").update({ kind: "foretag" }).eq("id", r.id)).error).not.toBeNull();
      expect((await u.anna.db.from("orgs").update({ customers_enabled: true }).eq("id", r.id)).error).not.toBeNull();
      expect((await u.anna.db.from("orgs").insert({ name: "Smyg AB", kind: "foretag" })).error).not.toBeNull();
      expect((await org(r.id)).kind).toBe("forening");
    });
  });

  describe("switches", () => {
    it("customers and stadgar: admins only", async () => {
      const r = await createOrg(u.anna.db, "Switchföreningen");
      if (!r.ok) throw new Error("org");
      must("member", await db().from("org_members").insert({ org_id: r.id, user_id: u.jonas.id, role: "member" }));
      expect((await u.jonas.db.rpc("set_org_modules", { p_org_id: r.id, p_customers: true, p_stadgar: null })).data).toBe(false);
      expect((await u.erik.db.rpc("set_org_modules", { p_org_id: r.id, p_customers: true, p_stadgar: null })).data).toBe(false);
      expect((await u.anna.db.rpc("set_org_modules", { p_org_id: r.id, p_customers: true, p_stadgar: false })).data).toBe(true);
      expect(await org(r.id)).toMatchObject({ customers_enabled: true, stadgar_enabled: false });
      expect((await u.anna.db.rpc("set_org_modules", { p_org_id: r.id, p_customers: null, p_stadgar: true })).data).toBe(true);
      expect(await org(r.id)).toMatchObject({ customers_enabled: true, stadgar_enabled: true });
    });

    it("customers off: the server makes none; on: one per domain with the Företag's read rule", async () => {
      const id = must("ftg", await db().rpc("create_foretag", { p_user: u.anna.id, p_name: "Kundlöst AB", p_root_name: "VD", p_person_name: "Anna" })) as string;
      expect(must("off", await db().rpc("customer_for_domain", { p_org_id: id, p_domain: "acme-mod.se", p_name: "Acme" }))).toBeNull();
      expect((await u.anna.db.rpc("set_org_modules", { p_org_id: id, p_customers: true, p_stadgar: null })).data).toBe(true);
      const customer = must("on", await db().rpc("customer_for_domain", { p_org_id: id, p_domain: "acme-mod.se", p_name: "Acme" })) as string;
      expect(customer).toBeTruthy();
      // Switching it off again hides nothing in the database: the data stays (the app hides the tab).
      expect((await u.anna.db.rpc("set_org_modules", { p_org_id: id, p_customers: false, p_stadgar: null })).data).toBe(true);
      expect((await u.anna.db.from("contexts").select("id").eq("id", customer)).data).toEqual([{ id: customer }]);
    });

    it("a förening's customers follow the Företag's rule: members see one only through a meeting they see", async () => {
      const r = await createOrg(u.anna.db, "Kundföreningen");
      if (!r.ok) throw new Error("org");
      must("member", await db().from("org_members").insert({ org_id: r.id, user_id: u.jonas.id, role: "member" }));
      expect((await u.anna.db.rpc("set_org_modules", { p_org_id: r.id, p_customers: true, p_stadgar: null })).data).toBe(true);
      const customer = must("c", await db().rpc("customer_for_domain", { p_org_id: r.id, p_domain: "kund-mod.se", p_name: "Kund" })) as string;
      const reads = async (n: Name) => ((await u[n].db.from("contexts").select("id").eq("id", customer)).data ?? []).length === 1;
      expect(await reads("anna")).toBe(true);
      expect(await reads("jonas")).toBe(false);
      expect((await u.jonas.db.from("contexts").update({ name: "Hack" }).eq("id", customer).select("id")).data ?? []).toEqual([]);
      expect((await u.anna.db.from("contexts").delete().eq("id", customer).select("id")).data ?? []).toEqual([]);
      const m = await meeting(r.id, u.anna, null);
      must("link", await db().from("meetings").update({ context_id: customer }).eq("id", m));
      expect(await reads("jonas")).toBe(true);
    });
  });

  describe("a förening with legacy group meetings and the tree off (0054's rule, kept)", () => {
    it("a plain member sees a group's meeting; a Privat möte stays private", async () => {
      const r = await createOrg(u.anna.db, `Gruppförening ${randomUUID().slice(0, 4)}`);
      if (!r.ok) throw new Error("org");
      must("member", await db().from("org_members").insert({ org_id: r.id, user_id: u.olle.id, role: "member" }));
      const grp = (must("g", await db().from("groups").insert({ org_id: r.id, name: "Gamla gruppen" }).select("id").single()) as { id: string }).id;
      const legacy = await meeting(r.id, u.anna, grp);
      const priv = await meeting(r.id, u.anna, grp, { private: true });
      expect((await org(r.id)).groups_enabled).toBe(false);
      expect(await canSee("olle", legacy)).toBe(true);
      expect(await canSee("olle", priv)).toBe(false);
    });
  });

  describe("turning the tree off in a company", () => {
    let orgId: string;
    const g = { vd: "", dev: "", sales: "" };
    const m = { vd: "", dev: "", whole: "", priv: "" };

    beforeAll(async () => {
      orgId = must("ftg", await db().rpc("create_foretag", { p_user: u.anna.id, p_name: "Trädlöst AB", p_root_name: "VD", p_person_name: "Anna" })) as string;
      g.vd = (must("root", await db().from("groups").select("id").eq("org_id", orgId).single()) as { id: string }).id;
      g.dev = must("dev", await u.anna.db.rpc("set_group", { p_org_id: orgId, p_id: null, p_name: "Utveckling", p_parent: g.vd })) as string;
      g.sales = must("sales", await u.anna.db.rpc("set_group", { p_org_id: orgId, p_id: null, p_name: "Sälj", p_parent: g.vd })) as string;
      must("members", await db().from("org_members").insert(["erik", "jonas", "maja", "olle"].map((n) => ({ org_id: orgId, user_id: u[n as Name].id, role: "member" }))));
      // Erik heads VD's level, Jonas in Utveckling, Maja in Sälj (cousins), Olle unplaced.
      must(
        "people",
        await db().from("people").insert([
          { org_id: orgId, name: "Erik", member_user_id: u.erik.id, group_id: g.vd },
          { org_id: orgId, name: "Jonas", member_user_id: u.jonas.id, group_id: g.dev },
          { org_id: orgId, name: "Maja", member_user_id: u.maja.id, group_id: g.sales },
        ]),
      );
      m.vd = await meeting(orgId, u.erik, g.vd);
      m.dev = await meeting(orgId, u.jonas, g.dev);
      m.priv = await meeting(orgId, u.jonas, g.dev, { private: true });
      m.whole = await meeting(orgId, u.anna, null);
    });

    it("before: the tree's rule", async () => {
      expect(await canSee("maja", m.dev)).toBe(false);
      expect(await canSee("jonas", m.vd)).toBe(false);
      expect(await canSee("olle", m.whole)).toBe(false);
    });

    it("only an admin turns it off", async () => {
      expect((await u.jonas.db.rpc("set_org_groups", { p_org_id: orgId, p_on: false, p_root_name: null })).data).toBe(false);
      expect((await u.anna.db.rpc("set_org_groups", { p_org_id: orgId, p_on: false, p_root_name: null })).data).toBe(true);
      expect((await org(orgId)).groups_enabled).toBe(false);
    });

    it("after: every member sees every non-private meeting, a group's too; an unplaced member as well", async () => {
      for (const n of ["maja", "olle", "jonas", "erik"] as Name[]) {
        expect(await canSee(n, m.dev), `${n} dev`).toBe(true);
        expect(await canSee(n, m.vd), `${n} vd`).toBe(true);
        expect(await canSee(n, m.whole), `${n} whole`).toBe(true);
      }
      // The rows under a meeting follow the meeting.
      expect((await u.olle.db.from("note_items").select("meeting_id").eq("meeting_id", m.dev)).error).toBeNull();
    });

    it("after: a Privat möte stays starter + attendees + admins, an unplaced member never", async () => {
      expect(await canSee("olle", m.priv)).toBe(false);
      expect(await canSee("maja", m.priv)).toBe(false);
      expect(await canSee("erik", m.priv)).toBe(false);
      expect(await canSee("jonas", m.priv)).toBe(true);
      expect(await canSee("anna", m.priv)).toBe(true);
    });

    it("after: a task from a meeting the receiver can't see (a Privat möte) is still held", async () => {
      must("task", await db().from("note_items").insert({ meeting_id: m.priv, id: "t-priv", section: "action", kind: "task", text: "Ring kunden", position: 0 }));
      const maja = (must("maja", await db().from("people").select("id").eq("org_id", orgId).eq("member_user_id", u.maja.id).single()) as { id: string }).id;
      const n = must("held", await db().rpc("create_task_handoffs", { p_meeting_id: m.priv, p_owners: [{ item_id: "t-priv", person_id: maja }] }));
      expect(n).toBe(1);
      // One she can see (a group's meeting, tree off) is never held.
      must("task2", await db().from("note_items").insert({ meeting_id: m.dev, id: "t-dev", section: "action", kind: "task", text: "Skriv rapporten", position: 0 }));
      expect(must("not held", await db().rpc("create_task_handoffs", { p_meeting_id: m.dev, p_owners: [{ item_id: "t-dev", person_id: maja }] }))).toBe(0);
    });

    it("on again: the rule as before", async () => {
      expect((await u.anna.db.rpc("set_org_groups", { p_org_id: orgId, p_on: true, p_root_name: "VD" })).data).toBe(true);
      expect(await canSee("olle", m.whole)).toBe(false);
      expect(await canSee("maja", m.dev)).toBe(false);
    });

    it("tree on: a task from a meeting the receiver can't see (a cousin's group) is held", async () => {
      must("task", await db().from("note_items").insert({ meeting_id: m.dev, id: "t-dev2", section: "action", kind: "task", text: "Granska koden", position: 1 }));
      const maja = (must("maja", await db().from("people").select("id").eq("org_id", orgId).eq("member_user_id", u.maja.id).single()) as { id: string }).id;
      expect(must("held", await db().rpc("create_task_handoffs", { p_meeting_id: m.dev, p_owners: [{ item_id: "t-dev2", person_id: maja }] }))).toBe(1);
    });

    it("never a Privat space", async () => {
      const space = must("privat", await u.olle.db.rpc("ensure_my_privat_space")) as string;
      expect((await u.olle.db.rpc("set_org_groups", { p_org_id: space, p_on: true, p_root_name: "X" })).data).toBe(false);
    });
  });

  describe("guest invites: never in a Företag (no DPA) or annat, whatever the switch says", () => {
    async function guestSetup(orgId: string) {
      // The org's own switch is on: the SQL block must still hold.
      must("switch on", await db().from("orgs").update({ invite_attendees: true, summary_mode: "all" }).eq("id", orgId));
      const meetingId = await meeting(orgId, u.anna, null);
      const email = u.guest.email.toLowerCase();
      const inv = must(
        "invite",
        await db().from("meeting_invites").insert({ meeting_id: meetingId, org_id: orgId, email, source: "calendar", status: "sent", sent_at: new Date().toISOString() }).select("id").single(),
      ) as { id: string };
      return { meetingId, inviteId: inv.id };
    }

    beforeAll(async () => {
      expect((await db().rpc("test_add_google_identity", { p_user: u.guest.id })).error).toBeNull();
    });

    for (const kind of ["foretag", "annat"] as const) {
      it(`${kind}: the claim is refused and a grant row shows nothing`, async () => {
        const orgId =
          kind === "foretag"
            ? (must("ftg", await db().rpc("create_foretag", { p_user: u.anna.id, p_name: `Gästfritt ${randomUUID().slice(0, 4)} AB`, p_root_name: "VD", p_person_name: "Anna" })) as string)
            : (must("annat", await u.anna.db.rpc("create_annat", { p_name: "Gästfri cirkel", p_root_name: "Alla", p_person_name: "Anna" })) as string);
        const { meetingId, inviteId } = await guestSetup(orgId);
        const claim = must("claim", await db().rpc("claim_meeting_invite", { p_invite_id: inviteId, p_user_id: u.guest.id, p_new_account: false })) as { outcome: string }[];
        expect(claim[0].outcome).toBe("gone");
        // Even a grant written directly never opens the meeting.
        must("grant", await db().from("meeting_guests").insert({ meeting_id: meetingId, user_id: u.guest.id, email: u.guest.email.toLowerCase() }));
        expect(await canSee("guest", meetingId)).toBe(false);
        expect((await u.guest.db.from("note_items").select("id").eq("meeting_id", meetingId)).data).toEqual([]);
        const person = must("p", await db().from("people").insert({ org_id: orgId, name: "Gäst", email: "gast-mod@exempel.se" }).select("id").single()) as { id: string };
        expect(must("may", await db().rpc("person_may_see_meeting", { p_person_id: person.id, p_meeting_id: meetingId }))).toBe(false);
      });
    }
  });

  describe("limits (0063): a förening and an annat count together; a company never", () => {
    it("the eleventh förening-or-annat is refused", async () => {
      const me = await createTestUser("mod-limit");
      for (let i = 0; i < 5; i++) expect((await createOrg(me.db, `Förening ${i}`)).ok).toBe(true);
      for (let i = 0; i < 5; i++) expect((await me.db.rpc("create_annat", { p_name: `Annat ${i}`, p_root_name: "Alla", p_person_name: "Jag" })).error).toBeNull();
      expect(await createOrg(me.db, "En för mycket")).toEqual({ ok: false, reason: "limit" });
      expect((await me.db.rpc("create_annat", { p_name: "En till", p_root_name: "Alla", p_person_name: "Jag" })).error?.message).toMatch(/org limit reached/);
      // A company is allow-listed (service role), never counted here.
      expect((await db().rpc("create_foretag", { p_user: me.id, p_name: "Bolaget AB", p_root_name: "VD", p_person_name: "Jag" })).error).toBeNull();
    });
  });
});
