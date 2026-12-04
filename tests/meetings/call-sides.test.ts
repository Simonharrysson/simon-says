import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { adminClient, createTestUser, hasLocalSupabase, type TestUser } from "@/test/local-supabase";

// A video call's sides as people (0097, lib/names/channels.ts): whose mic a session hears, and the
// calendar's one other guest for the tab side. Fictional people only.

vi.mock("@/lib/env", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/env")>();
  const { testEnv } = await import("@/test/env");
  const base = mod.parseEnv({
    ...testEnv,
    SUPABASE_URL: process.env.LOCAL_SUPABASE_API_URL ?? "http://127.0.0.1:54321",
    SUPABASE_ANON_KEY: process.env.LOCAL_SUPABASE_ANON_KEY ?? "anon",
    SUPABASE_SERVICE_ROLE_KEY: process.env.LOCAL_SUPABASE_SERVICE_ROLE_KEY ?? "service",
  });
  return { ...mod, getEnv: () => base };
});

const { loadCallPeople } = await import("@/lib/names/channels");
const { createOrg } = await import("@/lib/db/orgs");

describe.skipIf(!hasLocalSupabase)("loadCallPeople", () => {
  let starter: TestUser;
  let other: TestUser;
  let orgId: string;
  const ids = { starter: "", other: "", bo: "" };

  beforeAll(async () => {
    starter = await createTestUser("ada");
    other = await createTestUser("cilla");
    const r = await createOrg(starter.db, "Seglarklubben");
    if (!r.ok) throw new Error("org");
    orgId = r.id;
    const db = adminClient();
    const add = async (name: string, member_user_id: string | null) => {
      const { data, error } = await db.from("people").insert({ org_id: orgId, name, member_user_id }).select("id").single();
      if (error) throw new Error(error.message);
      return data.id as string;
    };
    ids.starter = await add("Ada Andersson", starter.id);
    ids.other = await add("Cilla Ceder", other.id);
    ids.bo = await add("Bo Berg", null);
  });

  async function meeting(opts: { call?: boolean; calendar?: unknown; guests?: { email: string; name: string | null; response?: string }[] } = {}) {
    const db = adminClient();
    const id = randomUUID();
    const { error } = await db.from("meetings").insert({
      id,
      org_id: orgId,
      started_by: starter.id,
      doc_id: `doc-${id}`,
      notes_tab_id: "t.notes",
      status: "live",
      consent_confirmed_at: new Date().toISOString(),
      ...(opts.call !== false ? { capture_source: "call" } : {}),
      ...(opts.calendar ? { calendar_event: opts.calendar } : {}),
    });
    if (error) throw new Error(error.message);
    for (const g of opts.guests ?? []) {
      const { error: ge } = await db.from("meeting_calendar_guests").insert({ meeting_id: id, email: g.email, name: g.name, response: g.response ?? "accepted" });
      if (ge) throw new Error(ge.message);
    }
    return id;
  }
  async function session(meetingId: string, recordedBy: string | null) {
    const id = `el-${randomUUID()}`;
    const { error } = await adminClient().from("el_sessions").insert({ id, meeting_id: meetingId, max_seconds: 3600, recorded_by: recordedBy });
    if (error) throw new Error(error.message);
    return id;
  }

  it("a room meeting: nothing", async () => {
    const m = await meeting({ call: false });
    await session(m, starter.id);
    expect(await loadCallPeople(m)).toBeNull();
  });

  it("each session's mic is whoever recorded it; the calendar's one other person names the tab of the starter's sessions only", async () => {
    const m = await meeting({ calendar: { title: "Möte", expected: [ids.starter, ids.bo], declined: [], others: 1, sole: ids.bo } });
    const mine = await session(m, starter.id);
    const theirs = await session(m, other.id);
    const old = await session(m, null);
    const call = (await loadCallPeople(m))!;
    expect(call.mic.get(mine)).toEqual({ name: "Ada Andersson", personId: ids.starter });
    expect(call.mic.get(theirs)).toEqual({ name: "Cilla Ceder", personId: ids.other });
    expect(call.mic.has(old)).toBe(false);
    expect(call.tab.get(mine)).toEqual({ name: "Bo Berg", personId: ids.bo });
    // Cilla took over: the starter is one of "the others" now, so the tab names nobody.
    expect(call.tab.has(theirs)).toBe(false);
  });

  it("one guest outside the people list: their calendar name; without a name, nobody", async () => {
    const named = await meeting({ calendar: { title: "Möte", expected: [ids.starter], declined: [], others: 1 }, guests: [{ email: "gast@example.org", name: "Gunnel Gäst" }] });
    const s1 = await session(named, starter.id);
    expect((await loadCallPeople(named))!.tab.get(s1)).toEqual({ name: "Gunnel Gäst", personId: null });
    const unnamed = await meeting({ calendar: { title: "Möte", expected: [ids.starter], declined: [], others: 1 }, guests: [{ email: "gast@example.org", name: null }] });
    const s2 = await session(unnamed, starter.id);
    expect((await loadCallPeople(unnamed))!.tab.has(s2)).toBe(false);
  });

  it("two others, or an event stored before 0097 (no count): no tab name", async () => {
    const two = await meeting({ calendar: { title: "Möte", expected: [ids.starter, ids.bo], declined: [], others: 2 }, guests: [{ email: "gast@example.org", name: "Gunnel Gäst" }] });
    const s1 = await session(two, starter.id);
    expect((await loadCallPeople(two))!.tab.has(s1)).toBe(false);
    const before = await meeting({ calendar: { title: "Möte", expected: [ids.starter, ids.bo], declined: [] } });
    const s2 = await session(before, starter.id);
    const call = (await loadCallPeople(before))!;
    expect(call.tab.has(s2)).toBe(false);
    expect(call.mic.get(s2)?.name).toBe("Ada Andersson");
  });
});
