import { beforeEach, describe, expect, it, vi } from "vitest";

// The org page's own member gate, without RLS (0107): an org row the viewer CAN read (as a creator
// who left could before 0107) without a membership row is a 404 before any service-role read:
// the member e-mails, the invites, the import, the Drive account. Everything is stubbed.

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const m = vi.hoisted(() => ({
  role: null as "admin" | "member" | null,
  admin: vi.fn(),
  memberList: vi.fn(),
  listPeople: vi.fn(),
  listMeetings: vi.fn(),
}));

class NotFound extends Error {}
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new NotFound("404");
  },
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
vi.mock("next-intl/server", () => ({ getLocale: async () => "sv", getTranslations: async () => (k: string) => k }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: "u-left", email: "left@example.com" } } }) } }),
}));
vi.mock("@/lib/supabase/admin", () => ({ supabaseAdmin: m.admin }));
vi.mock("@/lib/db/members", () => ({ orgMemberList: m.memberList }));
vi.mock("@/lib/db/orgs", async (orig) => ({
  ...(await orig<object>()),
  // The row is readable (RLS let it through); membership is what's missing.
  getOrg: async () => ({ id: ORG_ID, name: "Lämnad förening", kind: "forening", invite_code: "hemlig" }),
  memberRole: async () => m.role,
  listPeople: m.listPeople,
  listMeetings: m.listMeetings,
}));

const { default: OrgPage } = await import("./page");
const render = () => OrgPage({ params: Promise.resolve({ id: ORG_ID }), searchParams: Promise.resolve({ flik: "installningar" }) });

describe("org page member gate", () => {
  beforeEach(() => {
    for (const f of [m.admin, m.memberList, m.listPeople, m.listMeetings]) f.mockReset();
  });

  it("a readable org without a membership row is a 404, before any read of its data", async () => {
    m.role = null;
    await expect(render()).rejects.toBeInstanceOf(NotFound);
    expect(m.admin).not.toHaveBeenCalled();
    expect(m.memberList).not.toHaveBeenCalled();
    expect(m.listPeople).not.toHaveBeenCalled();
    expect(m.listMeetings).not.toHaveBeenCalled();
  });
});
