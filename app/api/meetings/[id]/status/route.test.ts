import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ user: null as { id: string } | null, row: null as { status: string } | null, eq: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({
    auth: { getUser: async () => ({ data: { user: m.user } }) },
    from: () => ({
      select: () => ({
        eq: (col: string, val: string) => {
          m.eq(col, val);
          return { maybeSingle: async () => ({ data: m.row, error: null }) };
        },
      }),
    }),
  }),
}));

import { GET } from "./route";

const ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const call = (id = ID) => GET(new Request(`http://x/api/meetings/${id}/status`) as never, { params: Promise.resolve({ id }) });

describe("GET /api/meetings/[id]/status", () => {
  beforeEach(() => {
    m.user = { id: "u" };
    m.row = { status: "ending" };
    m.eq.mockClear();
  });

  it("signed out: 401, nothing read", async () => {
    m.user = null;
    expect((await call()).status).toBe(401);
    expect(m.eq).not.toHaveBeenCalled();
  });

  it("only the status, as the user (RLS), never cached", async () => {
    const res = await call();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ending" });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(m.eq).toHaveBeenCalledWith("id", ID);
  });

  it("a meeting the user can't see answers like an unknown one", async () => {
    m.row = null;
    expect((await call()).status).toBe(404);
    expect((await call("not-a-uuid")).status).toBe(404);
  });
});
