import { describe, expect, it, vi } from "vitest";

// The default client would need the server's env: a test that reaches it fails loudly.
vi.mock("@/lib/supabase/admin", () => ({
  supabaseAdmin: () => {
    throw new Error("the default client was used");
  },
}));

import type { SupabaseClient } from "@supabase/supabase-js";
import { loadMeetingVoices, loadVoiceData } from "./read";

/** A client whose voice_turns read answers `rows`; the RPCs answer the candidates and the names. */
function fakeDb(rows: { user_id: string; start_at: string; end_at: string; confidence: number }[]) {
  const query = { select: () => query, eq: () => query, order: () => query, limit: async () => ({ data: rows, error: null }) };
  const rpc = (name: string) =>
    name === "voice_candidates_for"
      ? { select: async () => ({ data: [{ user_id: "u-anna" }], error: null }) }
      : Promise.resolve({ data: [{ user_id: "u-anna", name: "Anna Ek", person_id: "p-anna" }], error: null });
  return { from: () => query, rpc } as unknown as SupabaseClient;
}

describe("loadVoiceData with a given client (the bench's export)", () => {
  it("reads through the given client, never the default one", async () => {
    const data = await loadVoiceData("m1", fakeDb([{ user_id: "u-anna", start_at: "2026-01-10T10:00:01Z", end_at: "2026-01-10T10:00:04Z", confidence: 88 }]));
    expect(data?.turns).toEqual([{ userId: "u-anna", startMs: Date.parse("2026-01-10T10:00:01Z"), endMs: Date.parse("2026-01-10T10:00:04Z"), confidence: 88 }]);
    expect(data?.users.get("u-anna")).toEqual({ name: "Anna Ek", personId: "p-anna" });
    expect([...(data?.enrolled ?? [])]).toEqual(["p-anna"]);
  });

  it("names the lines its voice covers", async () => {
    const v = await loadMeetingVoices(
      "m1",
      "2026-01-10T10:00:00Z",
      [{ el_session_id: "s", segment_index: 0, run_index: 0, start_ms: 1000, end_ms: 4000, wall_start_at: "2026-01-10T10:00:01Z" }],
      fakeDb([{ user_id: "u-anna", start_at: "2026-01-10T10:00:01Z", end_at: "2026-01-10T10:00:04Z", confidence: 88 }]),
    );
    expect(v.lines.get("s:0:0")).toMatchObject({ name: "Anna Ek", level: "match", confidence: 88 });
  });

  it("nobody recognised: no voices", async () => {
    expect(await loadVoiceData("m1", fakeDb([]))).toBeNull();
  });
});
