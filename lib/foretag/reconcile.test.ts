import { beforeEach, describe, expect, it, vi } from "vitest";

// reconcileForetag when the Doc owner's grant has lapsed (security review of PR #81): the access
// that must go is queued by permission id with blocked_at (never dropped), the share row handed
// over to that queue, and a reshare or a share from before 0053 left alone. Fake database and Google.

const g = vi.hoisted(() => ({
  inserts: [] as { table: string; rows: unknown }[],
  deletes: [] as { table: string; filters: unknown[][] }[],
  lost: true,
}));

vi.mock("next/server", () => ({ after: () => undefined }));
vi.mock("./summary", () => ({ holdCrossingTasks: async () => undefined }));
vi.mock("@/lib/google/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/google/client")>();
  return {
    ...real,
    getGoogleAuth: async (userId: string) => {
      if (g.lost) throw new real.GoogleAuthLostError(userId, "test");
      return {};
    },
  };
});
vi.mock("@/lib/google/drive-account", () => ({ orgDriveClient: async () => ({}), DriveAccountLostError: class extends Error {} }));
vi.mock("@/lib/docs/create", () => ({ revokePermission: vi.fn(), revokeLegacyShare: vi.fn(), shareWith: vi.fn() }));
vi.mock("@/lib/docs/access", () => ({ recordDocShares: vi.fn() }));

const DATA: Record<string, unknown> = {
  orgs: { id: "org1", kind: "forening", groups_enabled: false },
  task_handoffs: [],
  meetings: [{ id: "m1", doc_id: "doc1", started_by: "starter", status: "done", started_at: "2026-11-01T10:00:00Z", drive_account_sub: null }],
  meeting_doc_shares: [
    { meeting_id: "m1", user_id: "gone", email: "gone@ekdala.test", permission_id: "perm-gone", preexisting: false },
    { meeting_id: "m1", user_id: "old", email: "old@ekdala.test", permission_id: null, preexisting: false },
  ],
};

function builder(table: string) {
  const filters: unknown[][] = [];
  let op: "select" | "delete" = "select";
  const b: Record<string, unknown> = {};
  for (const name of ["select", "eq", "in", "not", "order", "limit", "or"]) b[name] = (...a: unknown[]) => (filters.push([name, ...a]), b);
  b.delete = () => ((op = "delete"), b);
  b.insert = async (rows: unknown) => (g.inserts.push({ table, rows }), { error: null });
  b.maybeSingle = async () => ({ data: DATA[table], error: null });
  b.then = (resolve: (v: unknown) => unknown) => {
    if (op === "delete") g.deletes.push({ table, filters });
    return resolve({ data: op === "delete" ? null : DATA[table], error: null });
  };
  return b;
}

vi.mock("@/lib/supabase/admin", () => ({
  supabaseAdmin: () => ({
    from: builder,
    // Nobody but the starter sees the meeting any more.
    rpc: async () => ({ data: ["starter"], error: null }),
    auth: { admin: { getUserById: async (id: string) => ({ data: { user: { email: `${id}@ekdala.test` } } }) } },
  }),
}));

const { reconcileForetag } = await import("./reconcile");

beforeEach(() => {
  g.inserts = [];
  g.deletes = [];
  g.lost = true;
});

describe("reconcileForetag: the Doc owner's grant lapsed", () => {
  it("queues the share with blocked_at (never dropped) and hands the share row to the queue", async () => {
    const r = await reconcileForetag("org1");
    expect(r.blocked).toBe(1);
    expect(r.revoked).toBe(0);
    expect(g.inserts).toHaveLength(1);
    const rows = g.inserts[0].rows as Record<string, unknown>[];
    expect(g.inserts[0].table).toBe("doc_share_revocations");
    // Only the share with a permission id: one from before 0053 has nothing to revoke by id.
    // Whose share and which meeting (0078), so the cron can re-check them before it revokes.
    expect(rows).toEqual([
      { doc_id: "doc1", owner_user_id: "starter", permission_id: "perm-gone", org_id: "org1", drive_account_sub: null, blocked_at: expect.any(String), meeting_id: "m1", user_id: "gone" },
    ]);
    expect(g.deletes).toEqual([{ table: "meeting_doc_shares", filters: [["eq", "meeting_id", "m1"], ["in", "user_id", ["gone"]]] }]);
  });

  it("nothing is queued while the grant works", async () => {
    g.lost = false;
    const r = await reconcileForetag("org1");
    expect(r.blocked).toBe(0);
    expect(g.inserts).toEqual([]);
  });
});
