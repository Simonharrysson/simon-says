import { beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminClient, anonClient, createTestUser, hasLocalSupabase, seedMeeting, type TestUser } from "@/test/local-supabase";
import { createOrg } from "@/lib/db/orgs";
import { liveTopic, meetingTopic } from "@/lib/realtime/signals";

// 0100_realtime.sql: who may listen to a meeting's live signals (the realtime.messages policy
// asks realtime_may_listen), and that nobody but the triggers can send one.

describe.skipIf(!hasLocalSupabase)("realtime signals", () => {
  let a: TestUser;
  let b: TestUser;
  let meetingA: string;

  beforeAll(async () => {
    [a, b] = await Promise.all([createTestUser("rt-a"), createTestUser("rt-b")]);
    const ra = await createOrg(a.db, "Org A");
    const rb = await createOrg(b.db, "Org B");
    if (!ra.ok || !rb.ok) throw new Error("org setup failed");
    // seedMeeting writes meetings, el_sessions, speaker_map and note_items: every trigger fires.
    ({ meetingId: meetingA } = await seedMeeting(ra.id, a.id, "live"));
    await seedMeeting(rb.id, b.id, "live");
  });

  const may = async (u: TestUser, topic: string) => {
    const { data, error } = await u.db.rpc("realtime_may_listen", { p_topic: topic });
    expect(error).toBeNull();
    return data as boolean;
  };

  it("a member may listen to both topics of their meeting", async () => {
    expect(await may(a, meetingTopic(meetingA))).toBe(true);
    expect(await may(a, liveTopic(meetingA))).toBe(true);
  });

  it("another org's member may not", async () => {
    expect(await may(b, meetingTopic(meetingA))).toBe(false);
    expect(await may(b, liveTopic(meetingA))).toBe(false);
  });

  it("malformed or unknown topics are false, never an error", async () => {
    for (const topic of ["", "meeting:", `meeting:${meetingA}x`, `meeting:${meetingA.toUpperCase()}`, `other:${meetingA}`, "meeting:not-a-uuid", `meeting:${randomUUID()}`, `meeting:${meetingA}' or 1=1`]) {
      expect(await may(a, topic), topic).toBe(false);
    }
  });

  it("anon cannot ask at all", async () => {
    const { error } = await anonClient().rpc("realtime_may_listen", { p_topic: meetingTopic(meetingA) });
    expect(error).not.toBeNull();
  });

  it("nobody but the database sends a signal", async () => {
    const { error } = await a.db.rpc("realtime_signal", { p_topic: "meeting", p_meeting_id: meetingA, p_kind: "notes" });
    expect(error).not.toBeNull();
  });

  it("writes still succeed with the signal triggers in place", async () => {
    const admin = adminClient();
    const id = `rt-${randomUUID()}`;
    expect((await admin.from("note_items").insert({ meeting_id: meetingA, id, section: "decision", text: "Signal" })).error).toBeNull();
    expect((await admin.from("note_items").update({ text: "Signal 2" }).eq("id", id)).error).toBeNull();
    expect((await admin.from("note_items").delete().eq("id", id)).error).toBeNull();
    expect((await admin.from("meetings").update({ title: "Ny titel" }).eq("id", meetingA)).error).toBeNull();
  });
});
