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

const { loadCallPeople, saveCallGuests } = await import("@/lib/names/channels");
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

  async function meeting(opts: { call?: boolean; guests?: { others: number; person_id?: string | null } } = {}) {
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
    });
    if (error) throw new Error(error.message);
    if (opts.guests) {
      const { error: ge } = await db.from("meeting_call_guests").insert({ meeting_id: id, ...opts.guests });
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

  it("each session's mic is whoever recorded it; the calendar's one other person (a suggestion) only for the starter's sessions", async () => {
    const m = await meeting({ guests: { others: 1, person_id: ids.bo } });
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

  it("one guest outside the people list: only counted, never named", async () => {
    const m = await meeting({ guests: { others: 1 } });
    const s1 = await session(m, starter.id);
    expect((await loadCallPeople(m))!.tab.has(s1)).toBe(false);
  });

  it("two others, or no calendar event: no tab name", async () => {
    const two = await meeting({ guests: { others: 2 } });
    const s1 = await session(two, starter.id);
    expect((await loadCallPeople(two))!.tab.has(s1)).toBe(false);
    const before = await meeting();
    const s2 = await session(before, starter.id);
    const call = (await loadCallPeople(before))!;
    expect(call.tab.has(s2)).toBe(false);
    expect(call.mic.get(s2)?.name).toBe("Ada Andersson");
  });

  it("saveCallGuests: the count and the one other from any calendar's guest list, the starter left out", async () => {
    const m = await meeting();
    await saveCallGuests(m, orgId, { id: starter.id, email: starter.email }, [
      { email: starter.email, name: "Ada", response: "accepted" },
      { email: "bo@example.org", name: "Bo Berg", response: "accepted" },
    ]);
    const s1 = await session(m, starter.id);
    expect((await loadCallPeople(m))!.tab.get(s1)).toEqual({ name: "Bo Berg", personId: ids.bo });
    const { data } = await adminClient().from("meeting_call_guests").select("*").eq("meeting_id", m).single();
    expect(data).toMatchObject({ others: 1, person_id: ids.bo });
    // Only the count and a person id: no name or address column at all.
    expect(Object.keys(data!).sort()).toEqual(["created_at", "meeting_id", "others", "person_id"]);
    // An outside guest: the count only.
    const out = await meeting();
    await saveCallGuests(out, orgId, { id: starter.id, email: starter.email }, [{ email: "gast@example.org", name: "Gunnel Gäst", response: "accepted" }]);
    expect((await adminClient().from("meeting_call_guests").select("others, person_id").eq("meeting_id", out).single()).data).toEqual({ others: 1, person_id: null });
    // Members never read it (server only).
    expect((await starter.db.from("meeting_call_guests").select("meeting_id")).error).not.toBeNull();
  });
});
