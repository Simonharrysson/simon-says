import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fixtureSummary } from "@/lib/summaries/__fixtures__/rich-summary";

vi.mock("@/lib/supabase/admin", () => ({ supabaseAdmin: () => ({}) }));
const { aiTitlesFor } = await import("./cards");

// A fake service role: transcript_visible_ids lets `visible` through; the summaries table holds a
// summary for every meeting (so a leak would show). Fictional data.
function fakeAdmin(visible: string[]) {
  const asked: string[][] = [];
  const admin = {
    rpc: async (_fn: string, args: { p_ids: string[] }) => ({ data: args.p_ids.filter((id) => visible.includes(id)), error: null }),
    from: () => ({
      select: () => ({
        in: async (_col: string, ids: string[]) => {
          asked.push(ids);
          return { data: ids.map((id) => ({ meeting_id: id, summary: { ...fixtureSummary, title: `AI ${id}` } })), error: null };
        },
      }),
    }),
  };
  return { admin: admin as unknown as SupabaseClient, asked };
}

describe("aiTitlesFor (Hem: the AI title only where the transcript may be read)", () => {
  it("gives the AI title for visible meetings and never reads the others", async () => {
    const { admin, asked } = fakeAdmin(["m1"]);
    const titles = await aiTitlesFor("u1", ["m1", "m2"], admin);
    expect([...titles]).toEqual([["m1", "AI m1"]]);
    expect(asked.flat()).toEqual(["m1"]);
  });

  it("no viewer, or no transcript access: no AI titles at all", async () => {
    expect((await aiTitlesFor(null, ["m1"], fakeAdmin(["m1"]).admin)).size).toBe(0);
    const { admin, asked } = fakeAdmin([]);
    expect((await aiTitlesFor("u1", ["m1", "m2"], admin)).size).toBe(0);
    expect(asked).toEqual([]);
  });
});
