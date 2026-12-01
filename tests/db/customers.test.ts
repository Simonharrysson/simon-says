import { beforeAll, describe, expect, it } from "vitest";
import { adminClient, createTestUser, hasLocalSupabase, type TestUser } from "@/test/local-supabase";
import { linkBriefCustomers } from "@/lib/customers/link";
import type { Brief } from "@/lib/history/types";

// Kunder, one concept (0085) against the local stack: a customer born from the briefs carries its
// brief tier, and RLS follows it (a second admin never reads the first admin's private customer,
// a member reads only 'alla'); a calendar guest's domain adopts the same-name customer instead of
// making a second one; "Gjort" marks follow the brief tiers; a demoted admin's private customers go.
// Fictional data only.

const must = <T>(what: string, r: { data: T; error: { message: string } | null }): T => {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r.data;
};

const brief = (subject: string, over: Partial<Brief> = {}): Brief => ({ subject, description: null, brief: "x", next: null, watch: [], meetings: [], ...over });

describe.skipIf(!hasLocalSupabase)("customers (0085)", () => {
  let anna: TestUser; // admin
  let bo: TestUser; // second admin
  let cia: TestUser; // member
  let orgId: string;

  beforeAll(async () => {
    const admin = adminClient();
    [anna, bo, cia] = await Promise.all([createTestUser("cust-anna"), createTestUser("cust-bo"), createTestUser("cust-cia")]);
    orgId = must("create", await admin.rpc("create_foretag", { p_user: anna.id, p_name: "Kundbolaget", p_root_name: "VD", p_person_name: "Anna" })) as string;
    must("customers on", await admin.from("orgs").update({ customers_enabled: true }).eq("id", orgId));
    must("members", await admin.from("org_members").insert([{ org_id: orgId, user_id: bo.id, role: "admin" }, { org_id: orgId, user_id: cia.id, role: "member" }]));
  });

  const names = async (u: TestUser) => ((await u.db.from("contexts").select("name").eq("org_id", orgId).order("name")).data ?? []).map((r) => r.name as string);

  it("a private brief's subject is a private customer: only its admin reads it", async () => {
    const [b] = await linkBriefCustomers(orgId, `user:${anna.id}`, [brief("Bergvik Cykel")], adminClient());
    expect(b.customerId).toBeTruthy();
    expect(await names(anna)).toContain("Bergvik Cykel");
    expect(await names(bo)).not.toContain("Bergvik Cykel");
    expect(await names(cia)).not.toContain("Bergvik Cykel");
    // Bo can't rename it either.
    const upd = await bo.db.from("contexts").update({ name: "X" }).eq("id", b.customerId!).select("id");
    expect(upd.data ?? []).toEqual([]);
  });

  it("two admins' private customers may share a name; a shared brief widens a private one to its tier", async () => {
    const [mine] = await linkBriefCustomers(orgId, `user:${bo.id}`, [brief("Bergvik Cykel")], adminClient());
    const annas = (await anna.db.from("contexts").select("id").eq("org_id", orgId).eq("name", "Bergvik Cykel").single()).data!.id as string;
    expect(mine.customerId).not.toBe(annas);
    // An 'alla' brief names Tallbo, which was Anna's private customer: everyone reads it now.
    const [t] = await linkBriefCustomers(orgId, `user:${anna.id}`, [brief("Tallbo Sport")], adminClient());
    const [shared] = await linkBriefCustomers(orgId, "alla", [brief("Tallbo")], adminClient());
    expect(shared.customerId).toBe(t.customerId);
    expect(await names(cia)).toContain("Tallbo Sport");
    expect(await names(bo)).toContain("Tallbo Sport");
  });

  it("a calendar guest's domain adopts the same-name customer (no second one named by the domain)", async () => {
    const [k] = await linkBriefCustomers(orgId, "alla", [brief("Kvarnen", { website: "kvarnen.example" })], adminClient());
    const id = must("domain", await adminClient().rpc("customer_for_domain", { p_org_id: orgId, p_domain: "kvarnen.example", p_name: "Kvarnen" }));
    expect(id).toBe(k.customerId);
    const row = (await adminClient().from("contexts").select("domain, website, tier").eq("id", k.customerId!).single()).data;
    expect(row).toEqual({ domain: "kvarnen.example", website: "kvarnen.example", tier: "alla" });
  });

  it("a meeting with the customer keeps it readable by those who see the meeting", async () => {
    const [p] = await linkBriefCustomers(orgId, `user:${anna.id}`, [brief("Mötesbolaget")], adminClient());
    expect(await names(cia)).not.toContain("Mötesbolaget");
    must(
      "meeting",
      await adminClient().from("meetings").insert({ org_id: orgId, started_by: cia.id, doc_id: "doc", notes_tab_id: "t.0", status: "done", context_id: p.customerId, private: false }),
    );
    expect(await names(cia)).toContain("Mötesbolaget");
  });

  it("a shared ('alla') subject that rests on a Simon Says meeting becomes an admins customer (not every member sees the meeting)", async () => {
    const m = must(
      "meeting",
      await adminClient().from("meetings").insert({ org_id: orgId, started_by: anna.id, doc_id: "doc", notes_tab_id: "t.0", status: "done", private: true }).select("id").single(),
    ) as { id: string };
    const [b] = await linkBriefCustomers(orgId, "alla", [brief("Möteskunden AB", { meetings: [m.id] })], adminClient());
    expect((await adminClient().from("contexts").select("tier").eq("id", b.customerId!).single()).data).toEqual({ tier: "admins" });
    expect(await names(cia)).not.toContain("Möteskunden AB");
    expect(await names(bo)).toContain("Möteskunden AB");
  });

  it("Gjort marks follow the brief tiers (read only; written by the server)", async () => {
    const svc = adminClient();
    const src = "00000000-0000-4000-8000-0000000000aa";
    must("marks", await svc.from("customer_done").insert([
      { org_id: orgId, tier: "alla", source_id: src, item: "0123456789abcdef", done_by: cia.id },
      { org_id: orgId, tier: `user:${anna.id}`, source_id: src, item: "1123456789abcdef", done_by: anna.id },
    ]));
    const read = async (u: TestUser) => ((await u.db.from("customer_done").select("item").eq("org_id", orgId)).data ?? []).map((r) => r.item as string).sort();
    expect(await read(anna)).toEqual(["0123456789abcdef", "1123456789abcdef"]);
    expect(await read(bo)).toEqual(["0123456789abcdef"]);
    expect(await read(cia)).toEqual(["0123456789abcdef"]);
    const write = await cia.db.from("customer_done").insert({ org_id: orgId, tier: "alla", source_id: src, item: "2123456789abcdef" });
    expect(write.error).not.toBeNull();
  });

  it("a demoted admin's private customers (without meetings) and marks go", async () => {
    const svc = adminClient();
    const before = (await svc.from("contexts").select("name").eq("org_id", orgId).eq("tier", `user:${bo.id}`)).data ?? [];
    expect(before.length).toBeGreaterThan(0);
    must("demote", await svc.from("org_members").update({ role: "member" }).eq("org_id", orgId).eq("user_id", bo.id));
    expect((await svc.from("contexts").select("name").eq("org_id", orgId).eq("tier", `user:${bo.id}`)).data).toEqual([]);
  });
});
