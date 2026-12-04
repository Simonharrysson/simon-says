import { describe, expect, it, vi } from "vitest";

// PR E: the briefs endpoint builds nothing; a member gets { fresh: false } and no Claude call.
const ORG = "00000000-0000-4000-8000-00000000000a";
const m = vi.hoisted(() => ({ rebuildBriefs: vi.fn(), role: "member" as string | null }));
vi.mock("@/lib/history/briefs-rebuild", () => ({ rebuildBriefs: m.rebuildBriefs }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: "u1" } } }) } }) }));
vi.mock("@/lib/db/orgs", () => ({ myRole: async () => m.role }));

const { POST } = await import("./route");
const { NextRequest } = await import("next/server");
const call = () => POST(new NextRequest(`http://app.test/api/orgs/${ORG}/briefs`, { method: "POST" }), { params: Promise.resolve({ id: ORG }) });

describe("POST /api/orgs/[id]/briefs", () => {
  it("a member gets fresh: false and nothing is built", async () => {
    const res = await call();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, fresh: false });
    expect(m.rebuildBriefs).not.toHaveBeenCalled();
  });

  it("not a member: 404, nothing built", async () => {
    m.role = null;
    expect((await call()).status).toBe(404);
    expect(m.rebuildBriefs).not.toHaveBeenCalled();
  });
});
