import { beforeAll, describe, expect, it } from "vitest";
import { adminClient, createTestUser, hasLocalSupabase, type TestUser } from "@/test/local-supabase";

// 0075 "Leder tillsammans", LiU-like: Simon, Martin and Daniel lead together at the top (one box,
// one team); Hanna and Ivar report to the box; Mia under Hanna, Noa under Ivar. Every co-head sees
// exactly what a single head saw (the rule is unchanged: they sit in the team's parent group);
// nobody else gains anything. Only admins write; never a cycle; the per-org lock serialises edits.

const must = <T>(what: string, r: { data: T; error: { message: string } | null }): T => {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r.data;
};

type Name = "simon" | "martin" | "daniel" | "hanna" | "ivar" | "mia" | "noa" | "xa" | "xb";
const NAMES: Name[] = ["simon", "martin", "daniel", "hanna", "ivar", "mia", "noa", "xa", "xb"];

describe.skipIf(!hasLocalSupabase)("co-heads (0075)", () => {
  const u = {} as Record<Name, TestUser>;
  const p = {} as Record<Name, string>;
  let admin: TestUser;
  let second: TestUser;
  let orgId: string;
  let top: string;

  const db = () => adminClient();
  const groupOf = async (n: Name) => (must(n, await db().from("people").select("group_id").eq("id", p[n]).single()) as { group_id: string | null }).group_id;
  /** The team a person heads, read the new way (group_heads). */
  const headedBy = async (n: Name) =>
    ((must(`heads ${n}`, await db().from("group_heads").select("group_id").eq("person_id", p[n]).maybeSingle()) as { group_id: string } | null)?.group_id ?? null);
  /** The same, read the way deployed v1 does (groups.head_person_id). */
  const oldTeamOf = async (n: Name) =>
    ((must(`team ${n}`, await db().from("groups").select("id").eq("head_person_id", p[n]).is("archived_at", null).maybeSingle()) as { id: string } | null)?.id ?? null);
  const heads = async (group: string) =>
    ((must("heads", await db().from("group_heads").select("person_id").eq("group_id", group)) as { person_id: string }[]).map((r) => r.person_id).sort());
  const group = async (id: string) =>
    must("group", await db().from("groups").select("parent_group_id, depth, head_person_id, archived_at").eq("id", id).single()) as {
      parent_group_id: string | null;
      depth: number;
      head_person_id: string | null;
      archived_at: string | null;
    };
  const manage = (who: TestUser, n: Name, mode: "manager" | "top" | "none", manager: Name | null = null) =>
    who.db.rpc("set_manager", { p_person_id: p[n], p_mode: mode, p_manager_id: manager ? p[manager] : null });
  const together = (who: TestUser, n: Name, withN: Name) => who.db.rpc("set_co_head", { p_person_id: p[n], p_with_id: p[withN] });
  const leave = (who: TestUser, n: Name) => who.db.rpc("leave_co_head", { p_person_id: p[n] });
  /** The invariant: every head of an active team sits in that team's parent group. */
  const invariant = async () => {
    const rows = must("all heads", await db().from("group_heads").select("person_id, groups!inner(org_id, parent_group_id, archived_at)").eq("groups.org_id", orgId)) as unknown as {
      person_id: string;
      groups: { parent_group_id: string | null; archived_at: string | null };
    }[];
    for (const r of rows) {
      expect(r.groups.archived_at).toBeNull();
      const placed = (must("p", await db().from("people").select("group_id").eq("id", r.person_id).single()) as { group_id: string | null }).group_id;
      expect(placed).toBe(r.groups.parent_group_id);
    }
  };

  beforeAll(async () => {
    admin = await createTestUser("cohead-admin");
    second = await createTestUser("cohead-admin2");
    const users = await Promise.all(NAMES.map((n) => createTestUser(`cohead-${n}`)));
    NAMES.forEach((n, i) => (u[n] = users[i]));
    orgId = must("create", await db().rpc("create_foretag", { p_user: admin.id, p_name: "LiU-lika", p_root_name: "Ledning", p_person_name: "Admin" })) as string;
    must("members", await db().from("org_members").insert([...NAMES.map((n) => ({ org_id: orgId, user_id: u[n].id, role: "member" })), { org_id: orgId, user_id: second.id, role: "admin" }]));
    const rows = must("people", await db().from("people").insert(NAMES.map((n) => ({ org_id: orgId, name: n[0].toUpperCase() + n.slice(1), member_user_id: u[n].id }))).select("id, name")) as {
      id: string;
      name: string;
    }[];
    for (const n of NAMES) p[n] = rows.find((r) => r.name.toLowerCase() === n)!.id;
  });

  it("builds the box: Martin leads with Simon (who led nobody yet), Daniel (unplaced) with Martin", async () => {
    expect(must("simon", await manage(admin, "simon", "top"))).toBe("ok");
    top = (await groupOf("simon"))!;
    expect(must("martin", await together(admin, "martin", "simon"))).toBe("ok");
    expect(must("daniel", await together(admin, "daniel", "martin"))).toBe("ok");
    const box = (await headedBy("simon"))!;
    expect(box).not.toBeNull();
    expect(await headedBy("martin")).toBe(box);
    expect(await headedBy("daniel")).toBe(box);
    expect(await heads(box)).toEqual([p.simon, p.martin, p.daniel].sort());
    for (const n of ["simon", "martin", "daniel"] as Name[]) expect(await groupOf(n)).toBe(top);
    expect(await group(box)).toMatchObject({ parent_group_id: top, depth: 1, head_person_id: p.simon });
    // Heads report to the box (through any of its heads); members under the heads.
    expect(must("hanna", await manage(admin, "hanna", "manager", "martin"))).toBe("ok");
    expect(must("ivar", await manage(admin, "ivar", "manager", "daniel"))).toBe("ok");
    expect(must("mia", await manage(admin, "mia", "manager", "hanna"))).toBe("ok");
    expect(must("noa", await manage(admin, "noa", "manager", "ivar"))).toBe("ok");
    expect(await groupOf("hanna")).toBe(box);
    expect(await groupOf("ivar")).toBe(box);
    expect(await group((await headedBy("hanna"))!)).toMatchObject({ parent_group_id: box, depth: 2 });
    await invariant();
  });

  it("old head_person_id readers still work: the box's team is its first head's", async () => {
    const box = (await headedBy("martin"))!;
    expect(await oldTeamOf("simon")).toBe(box);
    expect(await oldTeamOf("martin")).toBeNull();
    expect(await oldTeamOf("hanna")).toBe(await headedBy("hanna"));
  });

  it("visibility per level: each co-head sees everything below; below never sees the box's; no sibling team", async () => {
    const box = (await headedBy("simon"))!;
    const hannas = (await headedBy("hanna"))!;
    const insert = async (row: Record<string, unknown>) =>
      (must("meeting", await db().from("meetings").insert({ org_id: orgId, doc_id: "doc", notes_tab_id: "t.0", status: "done", ...row }).select("id").single()) as { id: string }).id;
    const atTop = await insert({ started_by: u.simon.id, group_id: top });
    const privateTop = await insert({ started_by: u.simon.id, group_id: top, private: true });
    const forBox = await insert({ started_by: u.hanna.id, group_id: box });
    const forHanna = await insert({ started_by: u.mia.id, group_id: hannas });
    const sees = async (who: TestUser, m: string) => ((await who.db.from("meetings").select("id").eq("id", m)).data ?? []).length === 1;
    const viewers = async (m: string) => {
      const out: Name[] = [];
      for (const n of NAMES) if (await sees(u[n], m)) out.push(n);
      return out.sort();
    };
    // The box's own level: the box only (Simon started it). Below: nobody.
    expect(await viewers(atTop)).toEqual(["daniel", "martin", "simon"]);
    // A Privat möte stays starter + attendees + admins: not even a co-head.
    expect(await viewers(privateTop)).toEqual(["simon"]);
    // The box's team (the heads below): the box and the heads; never their members.
    expect(await viewers(forBox)).toEqual(["daniel", "hanna", "ivar", "martin", "simon"]);
    // Hanna's team: Hanna, Mia, every co-head (and Ivar, a level above it, as today); never Noa (sibling team).
    expect(await viewers(forHanna)).toEqual(["daniel", "hanna", "ivar", "martin", "mia", "simon"]);
    // Unplaced accounts see nothing of it.
    expect(await sees(u.xa, forHanna)).toBe(false);
    expect(await sees(admin, forHanna)).toBe(true);
  });

  it("never a cycle through a box; nothing changes when refused", async () => {
    const before = await groupOf("martin");
    expect(must("own box", await manage(admin, "martin", "manager", "simon"))).toBe("cycle");
    expect(must("below", await manage(admin, "martin", "manager", "mia"))).toBe("cycle");
    expect(must("hanna with mia", await together(admin, "hanna", "mia"))).toBe("cycle");
    // Hanna leads Mia alone: she can't join another box with her team.
    expect(must("hanna with ivar", await together(admin, "hanna", "ivar"))).toBe("has_reports");
    expect(must("self", await together(admin, "martin", "martin"))).toBe("invalid");
    expect(await groupOf("martin")).toBe(before);
    expect(await groupOf("hanna")).toBe(await headedBy("simon"));
    await invariant();
  });

  it("only admins; no direct writes; another org can't read the heads", async () => {
    expect(must("member", await together(u.hanna, "xa", "simon"))).toBe("forbidden");
    expect(must("member leave", await leave(u.martin, "martin"))).toBe("forbidden");
    const direct = await admin.db.from("group_heads").insert({ group_id: (await headedBy("simon"))!, person_id: p.xa });
    expect(direct.error).not.toBeNull();
    expect((await u.mia.db.from("group_heads").select("person_id").eq("group_id", (await headedBy("simon"))!)).data?.length).toBe(3);
    const other = await createTestUser("cohead-other");
    must("other org", await db().rpc("create_foretag", { p_user: other.id, p_name: "Andra", p_root_name: "Topp", p_person_name: "Otto" }));
    expect((await other.db.from("group_heads").select("person_id").eq("group_id", (await headedBy("simon"))!)).data ?? []).toEqual([]);
    expect(must("other admin", await together(other, "xa", "simon"))).toBe("forbidden");
  });

  it("the box moves as one, and its team with it", async () => {
    expect(must("xa top", await manage(admin, "xa", "top"))).toBe("ok");
    expect(must("box under xa", await manage(admin, "daniel", "manager", "xa"))).toBe("ok");
    const xas = (await headedBy("xa"))!;
    const box = (await headedBy("simon"))!;
    for (const n of ["simon", "martin", "daniel"] as Name[]) expect(await groupOf(n)).toBe(xas);
    expect(await group(box)).toMatchObject({ parent_group_id: xas, depth: 2 });
    expect((await group((await headedBy("hanna"))!)).depth).toBe(3);
    await invariant();
    expect(must("box back", await manage(admin, "simon", "top"))).toBe("ok");
    expect(await groupOf("martin")).toBe(top);
    expect((await group(xas)).archived_at).not.toBeNull();
    await invariant();
  });

  it("the old group RPCs never move one head of a box on their own", async () => {
    expect(must("old", await admin.db.rpc("set_person_group", { p_person_id: p.martin, p_group_id: (await headedBy("hanna"))! }))).toBe(false);
    expect(await groupOf("martin")).toBe(top);
  });

  it("leaving: the others keep the box and its people; the last head can't leave; an empty box stays", async () => {
    const box = (await headedBy("simon"))!;
    expect(must("daniel leaves", await leave(admin, "daniel"))).toBe("ok");
    expect(await headedBy("daniel")).toBeNull();
    expect(await groupOf("daniel")).toBe(top);
    expect(await heads(box)).toEqual([p.simon, p.martin].sort());
    expect(await groupOf("ivar")).toBe(box);
    // The first head leaves: the next one is head_person_id (old readers), the team stays.
    expect(must("simon leaves", await leave(admin, "simon"))).toBe("ok");
    expect(await group(box)).toMatchObject({ head_person_id: p.martin, archived_at: null });
    expect(must("last", await leave(admin, "martin"))).toBe("last_head");
    expect(must("not a head", await leave(admin, "daniel"))).toBe("invalid");
    // Back together. Out of the tree, a co-head goes alone: the others keep the box.
    expect(must("simon back", await together(admin, "simon", "martin"))).toBe("ok");
    expect(must("daniel back", await together(admin, "daniel", "simon"))).toBe("ok");
    expect(must("daniel out", await manage(admin, "daniel", "none"))).toBe("ok");
    expect(await groupOf("daniel")).toBeNull();
    expect(await heads(box)).toEqual([p.simon, p.martin].sort());
    // Two people leading nobody yet: the box is kept (never tidied away).
    expect(must("xa top", await manage(admin, "xa", "top"))).toBe("ok");
    expect(must("xb with xa", await together(admin, "xb", "xa"))).toBe("ok");
    const empty = (await headedBy("xa"))!;
    expect(await heads(empty)).toEqual([p.xa, p.xb].sort());
    expect((await group(empty)).archived_at).toBeNull();
    // One leaves: one head, nobody to lead: tidied as before.
    expect(must("xb leaves", await leave(admin, "xb"))).toBe("ok");
    expect((await group(empty)).archived_at).not.toBeNull();
    expect(await headedBy("xa")).toBeNull();
    await invariant();
  });

  it("unlinking a co-head's account clears their place and takes them out of the box", async () => {
    expect(must("daniel back", await together(admin, "daniel", "simon"))).toBe("ok");
    must("unlink", await db().from("people").update({ member_user_id: null }).eq("id", p.daniel));
    expect(await groupOf("daniel")).toBeNull();
    expect(await headedBy("daniel")).toBeNull();
    expect(await heads((await headedBy("simon"))!)).toEqual([p.simon, p.martin].sort());
    must("relink", await db().from("people").update({ member_user_id: u.daniel.id }).eq("id", p.daniel));
    await invariant();
  });

  it("two admins at once (lock): opposite 'lead together' and 'report to' never make a loop", async () => {
    for (let round = 0; round < 5; round++) {
      // xa and xb at the top, leading nobody.
      must("reset xa", await manage(admin, "xa", "top"));
      must("reset xb", await manage(admin, "xb", "top"));
      if (await headedBy("xb")) must("xb out of box", await leave(admin, "xb"));
      if (await headedBy("xa")) await leave(admin, "xa");
      must("reset xa 2", await manage(admin, "xa", "top"));
      must("reset xb 2", await manage(admin, "xb", "top"));
      const [a, b] = await Promise.all([together(admin, "xb", "xa"), manage(second, "xa", "manager", "xb")]);
      const results = [a.data ?? a.error?.code, b.data ?? b.error?.code];
      expect(results.filter((r) => r === "ok")).toHaveLength(1);
      expect(results.filter((r) => r !== "ok")).toEqual(["cycle"]);
      await invariant();
      // Same pair, both "lead together" in opposite directions: one box, both in it.
      if (await headedBy("xb")) await leave(admin, "xb");
      must("reset xa 3", await manage(admin, "xa", "top"));
      must("reset xb 3", await manage(admin, "xb", "top"));
      const [c, d] = await Promise.all([together(admin, "xb", "xa"), together(second, "xa", "xb")]);
      expect([c.data, d.data]).toEqual(["ok", "ok"]);
      expect(await headedBy("xa")).toBe(await headedBy("xb"));
      await invariant();
    }
  });

  it("an unlink (a plain UPDATE, its trigger takes the tree lock) racing the tree functions never breaks the box", async () => {
    // Each Promise.all runs two sessions at once: the service role's unlink and an admin's RPC.
    const placedHeads = async (team: string) => {
      const ids = await heads(team);
      const rows = must("p", await db().from("people").select("id, group_id").in("id", ids.length ? ids : [p.xa])) as { id: string; group_id: string | null }[];
      return rows.filter((r) => ids.includes(r.id));
    };
    for (let round = 0; round < 4; round++) {
      // xa and xb lead together at the top, nobody under them.
      must("xa", await manage(admin, "xa", "top"));
      if (!(await headedBy("xb")) || (await headedBy("xb")) !== (await headedBy("xa"))) must("xb", await together(admin, "xb", "xa"));
      const box = (await headedBy("xa"))!;
      const unlink = db().from("people").update({ member_user_id: null }).eq("id", p.xa);
      const rpc = round % 2 ? leave(admin, "xb") : manage(second, "xb", "manager", "simon");
      const [a, b] = await Promise.all([unlink, rpc]);
      // A detected deadlock may abort one side; nothing is ever half-written.
      for (const r of [a, b]) if (r.error) expect(r.error.code).toBe("40P01");
      await invariant();
      // Never an active box without a placed head.
      const g = await group(box);
      if (!g.archived_at && (await heads(box)).length) for (const h of await placedHeads(box)) expect(h.group_id).toBe(g.parent_group_id);
      // Back as before.
      must("relink xa", await db().from("people").update({ member_user_id: u.xa.id }).eq("id", p.xa));
      if (await headedBy("xb")) await leave(admin, "xb");
      if (await headedBy("xa")) await leave(admin, "xa");
      must("xb top", await manage(admin, "xb", "top"));
    }
  });
});
