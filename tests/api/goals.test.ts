import { beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminClient, createTestUser, hasLocalSupabase, seedMeeting, type TestUser } from "@/test/local-supabase";
import { createOrg, joinOrg } from "@/lib/db/orgs";

// The goals routes against the local stack as real signed-in users. Goals are made by people
// (0095): no route asks Claude for goals. Fictional data only.
const m = vi.hoisted(() => ({ db: null as SupabaseClient | null }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => m.db }));

const approve = (await import("@/app/api/orgs/[id]/goals/route")).POST;
const markDone = (await import("@/app/api/orgs/[id]/goals/[goalId]/route")).PATCH;
const decide = (await import("@/app/api/orgs/[id]/goals/suggestions/[suggestionId]/route")).POST;
const req = (url: string, body?: unknown) =>
  new NextRequest(url, { method: "POST", body: JSON.stringify(body ?? {}), headers: { "content-type": "application/json" } });
const callApprove = (orgId: string, body: unknown) => approve(req(`https://x.test/api/orgs/${orgId}/goals`, body), { params: Promise.resolve({ id: orgId }) });
const callDone = (orgId: string, goalId: string, body: unknown) =>
  markDone(new NextRequest(`https://x.test/api/orgs/${orgId}/goals/${goalId}`, { method: "PATCH", body: JSON.stringify(body), headers: { "content-type": "application/json" } }), {
    params: Promise.resolve({ id: orgId, goalId }),
  });
const callDecide = (orgId: string, suggestionId: string, action: string) =>
  decide(req(`https://x.test/api/orgs/${orgId}/goals/suggestions/${suggestionId}`, { action }), { params: Promise.resolve({ id: orgId, suggestionId }) });

describe.skipIf(!hasLocalSupabase)("goals routes", () => {
  let admin: TestUser;
  let member: TestUser;
  let orgId: string;

  beforeAll(async () => {
    [admin, member] = await Promise.all([createTestUser("gadmin"), createTestUser("gmember")]);
    const r = await createOrg(admin.db, "Spelföreningen Kortleken");
    if (!r.ok) throw new Error("org setup failed");
    orgId = r.id;
    const { data } = await adminClient().from("orgs").select("invite_code").eq("id", orgId).single();
    expect(await joinOrg(member.db, data!.invite_code as string)).toBe(orgId);
  });

  it("approve: admin stores, member denied, bad input refused", async () => {
    m.db = admin.db;
    expect((await callApprove(orgId, { goals: [{ title: " Fler spelkvällar ", why: "" }] })).status).toBe(200);
    expect((await callApprove(orgId, { goals: [{ title: "" }] })).status).toBe(400);
    m.db = member.db;
    expect((await callApprove(orgId, { goals: [] })).status).toBe(403);
    const { data } = await adminClient().from("org_goals").select("title, why").eq("org_id", orgId);
    expect(data).toEqual([{ title: "Fler spelkvällar", why: null }]);
  });

  // 0095: goals are made by people. Marking done is a person's act; saving the set keeps it.
  it("done: admin marks a goal done and back; saving the set again keeps the mark; member denied", async () => {
    m.db = admin.db;
    expect((await callApprove(orgId, { goals: [{ title: "Fler spelkvällar" }, { title: "Egen lokal" }] })).status).toBe(200);
    const goals = (await adminClient().from("org_goals").select("id, title").eq("org_id", orgId).order("position")).data!;
    const kvall = goals.find((g) => g.title === "Fler spelkvällar")!.id as string;
    expect((await callDone(orgId, kvall, { done: true })).status).toBe(200);
    const done = (await adminClient().from("org_goals").select("done_at, done_by").eq("id", kvall).single()).data!;
    expect(done.done_at).not.toBeNull();
    expect(done.done_by).toBe(admin.id);
    // Saved again (edited why, reordered): the same goal keeps its done mark.
    expect((await callApprove(orgId, { goals: [{ title: "Egen lokal" }, { title: "Fler spelkvällar", why: "Varje vecka" }] })).status).toBe(200);
    expect((await adminClient().from("org_goals").select("done_at").eq("id", kvall).single()).data!.done_at).toBe(done.done_at);
    expect((await callDone(orgId, kvall, { done: "ja" })).status).toBe(400);
    expect((await callDone(orgId, "00000000-0000-4000-8000-000000000000", { done: true })).status).toBe(404);
    m.db = member.db;
    expect((await callDone(orgId, kvall, { done: false })).status).toBe(403);
    m.db = admin.db;
    expect((await callDone(orgId, kvall, { done: false })).status).toBe(200);
    expect((await adminClient().from("org_goals").select("done_at, done_by").eq("id", kvall).single()).data).toEqual({ done_at: null, done_by: null });
  });

  it("suggestions: only the server stores them; Lägg till adds the goal with its meeting, once; Inte nu hides it for good; members can't", async () => {
    const { meetingId } = await seedMeeting(orgId, admin.id);
    // Only the service role may store suggestions.
    expect((await admin.db.rpc("add_goal_suggestions", { p_meeting_id: meetingId, p_goals: [{ title: "Egen hemsida", quote: "Vårt mål är en egen hemsida." }] })).error).not.toBeNull();
    const stored = await adminClient().rpc("add_goal_suggestions", { p_meeting_id: meetingId, p_goals: [{ title: "Egen hemsida", quote: "Vårt mål är en egen hemsida." }, { title: "Egen lokal" }, { title: "Ett nytt mål", quote: "Ett nytt mål är det." }] });
    // "Egen lokal" is already a goal: skipped.
    expect(stored.data).toBe(2);
    const rows = (await adminClient().from("goal_suggestions").select("id, title, quote").eq("meeting_id", meetingId)).data!;
    expect(rows.find((r) => r.title === "Egen hemsida")!.quote).toBe("Vårt mål är en egen hemsida.");
    const hemsida = rows.find((r) => r.title === "Egen hemsida")!.id as string;
    const nytt = rows.find((r) => r.title === "Ett nytt mål")!.id as string;

    // A member reads none and may decide none.
    expect((await member.db.from("goal_suggestions").select("id").eq("org_id", orgId)).data).toEqual([]);
    m.db = member.db;
    expect((await callDecide(orgId, hemsida, "add")).status).toBe(403);

    m.db = admin.db;
    expect((await callDecide(orgId, hemsida, "maybe")).status).toBe(400);
    const added = await callDecide(orgId, hemsida, "add");
    expect(added.status).toBe(200);
    const goal = (await adminClient().from("org_goals").select("title, from_meeting_id, done_at").eq("id", (await added.json()).goalId).single()).data!;
    expect(goal).toEqual({ title: "Egen hemsida", from_meeting_id: meetingId, done_at: null });
    expect((await adminClient().from("goal_suggestions").select("state").eq("id", hemsida).single()).data!.state).toBe("added");

    // Decided: never added again.
    expect((await callDecide(orgId, hemsida, "add")).status).toBe(404);
    expect((await admin.db.rpc("accept_goal_suggestion", { p_suggestion_id: hemsida })).error?.code).toBe("22023");
    expect((await callDecide(orgId, nytt, "dismiss")).status).toBe(200);
    expect((await callDecide(orgId, nytt, "add")).status).toBe(404);
    expect((await adminClient().from("goal_suggestions").select("state").eq("id", nytt).single()).data!.state).toBe("dismissed");
    // Dismissed: the same goal is not suggested again after a later meeting.
    const later = await seedMeeting(orgId, admin.id);
    expect((await adminClient().rpc("add_goal_suggestions", { p_meeting_id: later.meetingId, p_goals: [{ title: "ett  nytt MÅL" }] })).data).toBe(0);
    // Nothing was deleted: the goals are the three people set or added.
    const titles = (await adminClient().from("org_goals").select("title").eq("org_id", orgId)).data!.map((g) => g.title);
    expect(titles.sort()).toEqual(["Egen hemsida", "Egen lokal", "Fler spelkvällar"]);
  });

  it("suggestions: a full set (5 goals) adds nothing and says so", async () => {
    m.db = admin.db;
    expect((await callApprove(orgId, { goals: ["A", "B", "C", "D", "E"].map((title) => ({ title: `Mål ${title}` })) })).status).toBe(200);
    const { meetingId } = await seedMeeting(orgId, admin.id);
    await adminClient().rpc("add_goal_suggestions", { p_meeting_id: meetingId, p_goals: [{ title: "Ett sjätte mål" }] });
    const id = (await adminClient().from("goal_suggestions").select("id").eq("meeting_id", meetingId).single()).data!.id as string;
    const res = await callDecide(orgId, id, "add");
    expect(res.status).toBe(409);
    expect((await adminClient().from("org_goals").select("id", { count: "exact", head: true }).eq("org_id", orgId)).count).toBe(5);
    expect((await adminClient().from("goal_suggestions").select("state").eq("id", id).single()).data!.state).toBe("open");
  });

  // 0095 (security review): goals people write are the whole org's ('alla').
  it("manual goals always go to 'alla': saving ignores a tier, done and Lägg till act on 'alla' even for an admin with a narrower set", async () => {
    m.db = admin.db;
    // An older narrower set of the admin's own (from a "Bara jag" import).
    expect((await admin.db.rpc("set_org_goals", { p_org_id: orgId, p_goals: [{ title: "Mitt eget mål" }], p_tier: `user:${admin.id}` })).error).toBeNull();
    expect((await callApprove(orgId, { goals: [{ title: "Gemensamt mål" }], tier: `user:${admin.id}` })).status).toBe(200);
    const alla = (await adminClient().from("org_goals").select("id, title").eq("org_id", orgId).eq("tier", "alla")).data!;
    expect(alla.map((g) => g.title)).toEqual(["Gemensamt mål"]);
    expect((await adminClient().from("org_goals").select("title").eq("org_id", orgId).eq("tier", `user:${admin.id}`)).data).toEqual([{ title: "Mitt eget mål" }]);
    // Done: on the 'alla' goal; a goal of the narrower set is not reachable.
    expect((await callDone(orgId, alla[0].id as string, { done: true })).status).toBe(200);
    const mine = (await adminClient().from("org_goals").select("id").eq("org_id", orgId).eq("tier", `user:${admin.id}`).single()).data!.id as string;
    expect((await callDone(orgId, mine, { done: true })).status).toBe(404);
    // Lägg till: into 'alla'. The duplicate check never looks at a personal tier.
    const { meetingId } = await seedMeeting(orgId, admin.id);
    expect((await adminClient().rpc("add_goal_suggestions", { p_meeting_id: meetingId, p_goals: [{ title: "Mitt eget mål" }, { title: "Gemensamt mål" }] })).data).toBe(1);
    const id = (await adminClient().from("goal_suggestions").select("id").eq("meeting_id", meetingId).single()).data!.id as string;
    expect((await callDecide(orgId, id, "add")).status).toBe(200);
    expect((await adminClient().from("org_goals").select("title").eq("org_id", orgId).eq("tier", "alla").order("position")).data!.map((g) => g.title)).toEqual(["Gemensamt mål", "Mitt eget mål"]);
  });

  it("one-time move: an org with only 'admins' goals gets them as 'alla'; with 'alla' goals the 'admins' set stays", async () => {
    const svc = adminClient();
    const mk = async (name: string) => {
      const r = await createOrg(admin.db, name);
      if (!r.ok) throw new Error("org");
      return r.id;
    };
    const onlyAdmins = await mk("Schackklubben Löparen");
    const both = await mk("Schackklubben Tornet");
    expect((await admin.db.rpc("set_org_goals", { p_org_id: onlyAdmins, p_goals: [{ title: "Fler juniorer" }], p_tier: "admins" })).error).toBeNull();
    expect((await admin.db.rpc("set_org_goals", { p_org_id: both, p_goals: [{ title: "Ny klubblokal" }], p_tier: "admins" })).error).toBeNull();
    expect((await admin.db.rpc("set_org_goals", { p_org_id: both, p_goals: [{ title: "Fler turneringar" }], p_tier: "alla" })).error).toBeNull();
    // Only the service role runs it.
    expect((await admin.db.rpc("move_admins_goals_to_alla")).error).not.toBeNull();
    expect((await svc.rpc("move_admins_goals_to_alla")).error).toBeNull();
    expect((await svc.from("org_goals").select("title, tier").eq("org_id", onlyAdmins)).data).toEqual([{ title: "Fler juniorer", tier: "alla" }]);
    const kept = (await svc.from("org_goals").select("title, tier").eq("org_id", both).order("tier")).data;
    expect(kept).toEqual([
      { title: "Ny klubblokal", tier: "admins" },
      { title: "Fler turneringar", tier: "alla" },
    ]);
  });
});
