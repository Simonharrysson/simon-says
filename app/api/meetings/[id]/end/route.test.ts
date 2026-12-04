import { beforeEach, describe, expect, it, vi } from "vitest";

// PR E: ending a meeting makes no briefs call (the Kunder briefs were a Claude call per meeting
// end, and nothing shows them any more). Everything around the route is mocked; nothing leaves.

const ORG = "00000000-0000-4000-8000-00000000000a";
const MEETING = "00000000-0000-4000-8000-00000000000b";
const pending: Promise<unknown>[] = [];
const m = vi.hoisted(() => ({
  rebuildBriefs: vi.fn(),
  finishMeeting: vi.fn(),
  claimEnd: vi.fn(),
}));

vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (fn: () => unknown) => {
    pending.push(Promise.resolve().then(fn));
  },
}));
vi.mock("@/lib/history/briefs-rebuild", () => ({ rebuildBriefs: m.rebuildBriefs }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: "u1" } } }) },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: MEETING, org_id: ORG }, error: null }) }) }) }),
  }),
}));
vi.mock("@/lib/db/orgs", () => ({ memberRole: async () => "admin" }));
vi.mock("@/lib/db/events", () => ({ logEvent: async () => undefined }));
vi.mock("@/lib/meetings/tick", () => ({
  claimEnd: m.claimEnd,
  finishMeeting: m.finishMeeting,
  saveLateTaskAnswers: async () => true,
  END_BUDGET_MS: 60_000,
}));

const { POST } = await import("./route");
const { NextRequest } = await import("next/server");

const call = () => POST(new NextRequest(`http://app.test/api/meetings/${MEETING}/end`, { method: "POST", body: "{}" }), { params: Promise.resolve({ id: MEETING }) });

describe("POST /api/meetings/[id]/end", () => {
  beforeEach(() => {
    pending.length = 0;
    m.rebuildBriefs.mockReset().mockResolvedValue({ ok: true, fresh: true });
    m.finishMeeting.mockReset().mockResolvedValue("done");
    m.claimEnd.mockReset().mockResolvedValue("claimed");
  });

  it("finishes the meeting and never builds the briefs (no Claude call for them)", async () => {
    const res = await call();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ result: "ending" });
    await Promise.all(pending);
    expect(m.finishMeeting).toHaveBeenCalledWith(MEETING, expect.objectContaining({ deadlineAt: expect.any(Date) }));
    expect(m.rebuildBriefs).not.toHaveBeenCalled();
  });
});
