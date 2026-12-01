import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminClient, createTestUser, hasLocalSupabase, type TestUser } from "@/test/local-supabase";
import { createOrg, joinOrg } from "@/lib/db/orgs";

// "Tips från Claude" route against the local stack. Claude is mocked (fetchTips); fictional data.
const current = vi.hoisted(() => ({ db: null as SupabaseClient | null }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => current.db }));
vi.mock("@/lib/env", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/env")>();
  const { testEnv } = await import("@/test/env");
  const base = mod.parseEnv({
    ...testEnv,
    SUPABASE_URL: process.env.LOCAL_SUPABASE_API_URL ?? "http://127.0.0.1:54321",
    SUPABASE_ANON_KEY: process.env.LOCAL_SUPABASE_ANON_KEY ?? "anon",
    SUPABASE_SERVICE_ROLE_KEY: process.env.LOCAL_SUPABASE_SERVICE_ROLE_KEY ?? "service",
  });
  return { ...mod, getEnv: () => ({ ...base, GLOBAL_DAILY_USD: 1_000_000 }) };
});
const claude = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock("@/lib/live/tips", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/live/tips")>()),
  fetchTips: claude.fn,
}));

const { POST } = await import("@/app/api/meetings/[id]/tips/route");
const { MAX_TIP_CALLS } = await import("@/lib/live/tips");

const call = (id: string, body: Record<string, unknown> = {}) =>
  POST(new NextRequest(`https://x.test/api/meetings/${id}/tips`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } }), {
    params: Promise.resolve({ id }),
  });

async function inviteCode(orgId: string): Promise<string> {
  const { data } = await adminClient().from("orgs").select("invite_code").eq("id", orgId).single();
  return data!.invite_code as string;
}

describe.skipIf(!hasLocalSupabase)("POST /api/meetings/[id]/tips", () => {
  let starter: TestUser;
  let member: TestUser;
  let orgId: string;

  beforeAll(async () => {
    [starter, member] = await Promise.all([createTestUser("tips-starter"), createTestUser("tips-member")]);
    const r = await createOrg(starter.db, "Tipsföreningen");
    if (!r.ok) throw new Error("org");
    orgId = r.id;
    expect(await joinOrg(member.db, await inviteCode(orgId))).toBe(orgId);
  });

  beforeEach(() => {
    claude.fn.mockReset();
    claude.fn.mockResolvedValue({ ok: true, tips: [{ kind: "question", text: "Vem bokar lokalen?" }] });
  });

  /** A live meeting with `chars` characters of talk, plus its session. */
  async function meeting(chars = 600) {
    const { data, error } = await adminClient()
      .from("meetings")
      .insert({ org_id: orgId, started_by: starter.id, doc_id: "doc", notes_tab_id: "t.notes", status: "live", consent_confirmed_at: new Date().toISOString() })
      .select("id")
      .single();
    if (error) throw new Error(error.message);
    const id = data.id as string;
    const s = `el-${randomUUID()}`;
    await adminClient().from("el_sessions").insert({ id: s, meeting_id: id, max_seconds: 600, kind: "test" });
    const text = "Vi pratar om budgeten för hackathonet i februari. ".repeat(Math.ceil(chars / 50)).slice(0, Math.max(1, chars));
    await adminClient().from("segments").insert({ meeting_id: id, el_session_id: s, segment_index: 0, run_index: 0, speaker: "speaker_0", text: text.slice(0, 2000), start_ms: 1000, end_ms: 9000 });
    return id;
  }

  it("the starter gets tips; only a count is logged", async () => {
    const id = await meeting();
    current.db = starter.db;
    const res = await call(id, { shown: ["Ett äldre tips"] });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ tips: [{ kind: "question", text: "Vem bokar lokalen?" }] });
    const input = claude.fn.mock.calls[0][1];
    expect(input.shown).toEqual(["Ett äldre tips"]);
    expect(input.lines[0].text).toContain("budgeten");
    const { data } = await adminClient().from("meeting_events").select("detail").eq("meeting_id", id).eq("kind", "tip");
    expect(data).toEqual([{ detail: { n: 1 } }]);
    // Spaced: a second call right away does not reach Claude.
    expect(await (await call(id)).json()).toEqual({ tips: [], skipped: "soon" });
    expect(claude.fn).toHaveBeenCalledTimes(1);
  });

  it("two calls at once: exactly one reaches Claude (the claim is atomic); a failed call gives it back", async () => {
    const id = await meeting();
    current.db = starter.db;
    let release!: () => void;
    claude.fn.mockImplementation(() => new Promise((r) => (release = () => r({ ok: true, tips: [{ kind: "idea", text: "Ett tips" }] }))));
    const both = Promise.all([call(id), call(id)]);
    await new Promise((r) => setTimeout(r, 1500));
    release?.();
    const bodies = await Promise.all((await both).map((r) => r.json()));
    expect(claude.fn).toHaveBeenCalledTimes(1);
    expect(bodies.filter((b) => b.tips.length === 1)).toHaveLength(1);
    expect(bodies.filter((b) => b.skipped === "soon")).toHaveLength(1);
    expect((await adminClient().from("meeting_events").select("id").eq("meeting_id", id).eq("kind", "tip")).data).toHaveLength(1);

    const failing = await meeting();
    claude.fn.mockResolvedValue({ ok: false, reason: "request" });
    expect(await (await call(failing)).json()).toEqual({ tips: [], skipped: "failed" });
    expect((await adminClient().from("meeting_events").select("id").eq("meeting_id", failing).eq("kind", "tip")).data).toEqual([]);

    // A call that throws gives it back too.
    const throwing = await meeting();
    claude.fn.mockRejectedValue(new Error("boom"));
    await expect(call(throwing)).rejects.toThrow("boom");
    expect((await adminClient().from("meeting_events").select("id").eq("meeting_id", throwing).eq("kind", "tip")).data).toEqual([]);
  });

  it("a name waiting for Stämmer reaches the prompt as a neutral Talare n, a confirmed one by name", async () => {
    const id = await meeting();
    const { data: s } = await adminClient().from("el_sessions").select("id").eq("meeting_id", id).single();
    await adminClient().from("segments").insert({ meeting_id: id, el_session_id: s!.id, segment_index: 1, run_index: 0, speaker: "speaker_1", text: "Jag håller med om budgeten.", start_ms: 10_000, end_ms: 12_000 });
    await adminClient().from("speaker_map").insert([
      { meeting_id: id, el_session_id: s!.id, speaker_label: "speaker_0", display_name: "Jonas", needs_confirm: true, named_by: "round" },
      { meeting_id: id, el_session_id: s!.id, speaker_label: "speaker_1", display_name: "Karin Ek", needs_confirm: false, named_by: "human" },
    ]);
    current.db = starter.db;
    expect((await call(id)).status).toBe(200);
    const lines = claude.fn.mock.calls[0][1].lines as { who: string }[];
    expect(lines.map((l) => l.who)).toEqual(["Talare 1", "Karin Ek"]);
  });

  it("never for another member (403), nor while paused, when the talk hasn't moved, or over the cap", async () => {
    current.db = member.db;
    const id = await meeting();
    expect((await call(id)).status).toBe(403);

    current.db = starter.db;
    await adminClient().from("meeting_events").insert({ meeting_id: id, kind: "paused", detail: {} });
    expect(await (await call(id)).json()).toEqual({ tips: [], skipped: "paused" });

    const quiet = await meeting(50);
    expect(await (await call(quiet)).json()).toEqual({ tips: [], skipped: "quiet" });

    const capped = await meeting();
    const long = new Date(Date.now() - 3600_000).toISOString();
    await adminClient().from("meeting_events").insert(Array.from({ length: MAX_TIP_CALLS }, () => ({ meeting_id: capped, kind: "tip", detail: { n: 1 }, at: long })));
    expect(await (await call(capped)).json()).toEqual({ tips: [], skipped: "cap" });
    expect(claude.fn).not.toHaveBeenCalled();
  });
});
