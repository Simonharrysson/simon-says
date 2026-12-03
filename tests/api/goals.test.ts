import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminClient, createTestUser, hasLocalSupabase, seedMeeting, type TestUser } from "@/test/local-supabase";
import { createOrg, joinOrg } from "@/lib/db/orgs";

// The goals routes against the local stack as real signed-in users. Claude is mocked: the admin
// gate and the too-few-meetings check must stop before any call. Fictional data only.
const m = vi.hoisted(() => ({ db: null as SupabaseClient | null, proposeGoals: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => m.db }));
vi.mock("@/lib/dashboard/goals", () => ({ proposeGoals: m.proposeGoals }));

const propose = (await import("@/app/api/orgs/[id]/goals/propose/route")).POST;
const approve = (await import("@/app/api/orgs/[id]/goals/route")).POST;
const markDone = (await import("@/app/api/orgs/[id]/goals/[goalId]/route")).PATCH;
const decide = (await import("@/app/api/orgs/[id]/goals/suggestions/[suggestionId]/route")).POST;
const req = (url: string, body?: unknown) =>
  new NextRequest(url, { method: "POST", body: JSON.stringify(body ?? {}), headers: { "content-type": "application/json" } });
const callPropose = (orgId: string) => propose(req(`https://x.test/api/orgs/${orgId}/goals/propose`), { params: Promise.resolve({ id: orgId }) });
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

  beforeEach(() => {
    m.proposeGoals.mockReset();
    m.proposeGoals.mockResolvedValue({ ok: true, goals: [{ title: "Fler spelkvällar", why: null }], explanation: "x", usage: {} });
  });

  it("propose: a member gets 403 and no Claude call", async () => {
    m.db = member.db;
    const res = await callPropose(orgId);
    expect(res.status).toBe(403);
    expect(m.proposeGoals).not.toHaveBeenCalled();
  });

  it("propose: fewer than 3 ended meetings → 409 and no Claude call; with 3 → the proposal", async () => {
    m.db = admin.db;
    const res = await callPropose(orgId);
    expect(res.status).toBe(409);
    expect(m.proposeGoals).not.toHaveBeenCalled();
    for (let i = 0; i < 3; i++) await seedMeeting(orgId, admin.id);
    const ok = await callPropose(orgId);
    expect(ok.status).toBe(200);
    expect((await ok.json()).goals).toEqual([{ title: "Fler spelkvällar", why: null }]);
    expect(m.proposeGoals).toHaveBeenCalledTimes(1);
  });

  it("propose: at most 3 per förening per 24 h; the 4th gets 429 and no Claude call", async () => {
    m.db = admin.db;
    // The previous test used one; two more go through.
    for (let i = 0; i < 2; i++) expect((await callPropose(orgId)).status).toBe(200);
    const limited = await callPropose(orgId);
    expect(limited.status).toBe(429);
    expect((await limited.json()).message).toBe("Du har bett om förslag tre gånger i dag. Försök igen i morgon.");
    expect(m.proposeGoals).toHaveBeenCalledTimes(2);
    const { count } = await adminClient().from("goal_proposals").select("*", { count: "exact", head: true }).eq("org_id", orgId);
    expect(count).toBe(3);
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
    expect((await admin.db.rpc("add_goal_suggestions", { p_meeting_id: meetingId, p_titles: ["Egen hemsida"] })).error).not.toBeNull();
    const stored = await adminClient().rpc("add_goal_suggestions", { p_meeting_id: meetingId, p_titles: ["Egen hemsida", "Egen lokal", "Ett nytt mål"] });
    // "Egen lokal" is already a goal: skipped.
    expect(stored.data).toBe(2);
    const rows = (await adminClient().from("goal_suggestions").select("id, title").eq("meeting_id", meetingId)).data!;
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
    expect((await adminClient().rpc("add_goal_suggestions", { p_meeting_id: later.meetingId, p_titles: ["ett  nytt MÅL"] })).data).toBe(0);
    // Nothing was deleted: the goals are the three people set or added.
    const titles = (await adminClient().from("org_goals").select("title").eq("org_id", orgId)).data!.map((g) => g.title);
    expect(titles.sort()).toEqual(["Egen hemsida", "Egen lokal", "Fler spelkvällar"]);
  });

  it("suggestions: a full set (5 goals) adds nothing and says so", async () => {
    m.db = admin.db;
    expect((await callApprove(orgId, { goals: ["A", "B", "C", "D", "E"].map((title) => ({ title: `Mål ${title}` })) })).status).toBe(200);
    const { meetingId } = await seedMeeting(orgId, admin.id);
    await adminClient().rpc("add_goal_suggestions", { p_meeting_id: meetingId, p_titles: ["Ett sjätte mål"] });
    const id = (await adminClient().from("goal_suggestions").select("id").eq("meeting_id", meetingId).single()).data!.id as string;
    const res = await callDecide(orgId, id, "add");
    expect(res.status).toBe(409);
    expect((await adminClient().from("org_goals").select("id", { count: "exact", head: true }).eq("org_id", orgId)).count).toBe(5);
    expect((await adminClient().from("goal_suggestions").select("state").eq("id", id).single()).data!.state).toBe("open");
  });
});
