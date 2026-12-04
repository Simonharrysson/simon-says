import { beforeEach, describe, expect, it, vi } from "vitest";

// The stray-user deletion after a consent that came back as another Google account: only a user
// this very exchange created, signed in once, with no rows anywhere. Anything else: never deleted.

const m = vi.hoisted(() => ({
  counts: {} as Record<string, number>,
  failing: null as string | null,
  deleteUser: vi.fn(),
  asked: [] as string[],
}));
vi.mock("@/lib/supabase/admin", () => ({
  supabaseAdmin: () => ({
    auth: { admin: { deleteUser: m.deleteUser } },
    from: (table: string) => ({
      select: () => ({
        eq: async (_col: string, _id: string) => {
          m.asked.push(table);
          if (m.failing === table) return { count: null, error: { message: "down" } };
          return { count: m.counts[table] ?? 0, error: null };
        },
      }),
    }),
  }),
}));

const { removeStrayUser } = await import("./stray-user");

const START = Date.parse("2026-12-04T10:00:00.000Z");
const at = (ms: number) => new Date(START + ms).toISOString();

beforeEach(() => {
  m.counts = {};
  m.failing = null;
  m.asked = [];
  m.deleteUser.mockReset().mockResolvedValue({ error: null });
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("removeStrayUser", () => {
  it("a truly brand-new user (created and first signed in by this exchange, no rows): deleted", async () => {
    expect(await removeStrayUser({ id: "u-new", created_at: at(300), last_sign_in_at: at(400) }, START)).toBe(true);
    expect(m.deleteUser).toHaveBeenCalledWith("u-new");
    expect(m.asked).toContain("org_members");
  });

  it("created 1 s before the flow (a normal sign-up just before): never deleted", async () => {
    expect(await removeStrayUser({ id: "u-b", created_at: at(-1_000), last_sign_in_at: at(-1_000) }, START)).toBe(false);
    expect(m.deleteUser).not.toHaveBeenCalled();
  });

  it("signed in again later than its creation (not its first and only sign-in): never deleted", async () => {
    expect(await removeStrayUser({ id: "u-c", created_at: at(100), last_sign_in_at: at(5_000) }, START)).toBe(false);
    expect(await removeStrayUser({ id: "u-c", created_at: at(100), last_sign_in_at: null }, START)).toBe(false);
    expect(m.deleteUser).not.toHaveBeenCalled();
  });

  it("a user with an org_members row (or any other app row): never deleted", async () => {
    m.counts = { org_members: 1 };
    expect(await removeStrayUser({ id: "u-d", created_at: at(100), last_sign_in_at: at(200) }, START)).toBe(false);
    m.counts = { user_settings: 1 };
    expect(await removeStrayUser({ id: "u-d", created_at: at(100), last_sign_in_at: at(200) }, START)).toBe(false);
    expect(m.deleteUser).not.toHaveBeenCalled();
  });

  it("a failed read is a no: never deleted", async () => {
    m.failing = "meetings";
    expect(await removeStrayUser({ id: "u-e", created_at: at(100), last_sign_in_at: at(200) }, START)).toBe(false);
    expect(m.deleteUser).not.toHaveBeenCalled();
  });
});
