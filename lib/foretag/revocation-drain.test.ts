import { beforeEach, describe, expect, it, vi } from "vitest";

// drainForetagQueues' revocation queue (follow-ups from the security re-review of PR #81):
// (a) a queued revocation that runs after the person rejoined (and may see the meeting again) must
//     not remove their new access: membership and visibility are re-checked at run time;
// (b) one that fails MAX_ATTEMPTS times for a reason other than a lapsed grant is kept and flagged
//     (blocked_at), never deleted, so the admins see it.
// Fake database and Google.

const g = vi.hoisted(() => ({
  revocations: [] as Record<string, unknown>[],
  shares: [] as Record<string, unknown>[],
  meetings: [] as Record<string, unknown>[],
  viewers: [] as string[],
  viewersSeq: null as string[][] | null,
  viewersError: false,
  revoke: vi.fn(async () => undefined),
  updates: [] as { table: string; values: Record<string, unknown>; filters: unknown[][] }[],
  deletes: [] as { table: string; filters: unknown[][] }[],
  upserts: [] as { table: string; rows: unknown; opts: unknown }[],
}));

vi.mock("next/server", () => ({ after: () => undefined }));
vi.mock("./summary", () => ({ holdCrossingTasks: async () => undefined }));
vi.mock("@/lib/google/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/google/client")>();
  return { ...real, getGoogleAuth: async () => ({}) };
});
vi.mock("@/lib/google/drive-account", () => ({ orgDriveClient: async () => ({}), DriveAccountLostError: class extends Error {} }));
vi.mock("@/lib/docs/create", () => ({ revokePermission: g.revoke, revokeLegacyShare: vi.fn(), shareWith: vi.fn() }));
vi.mock("@/lib/docs/access", () => ({ recordDocShares: vi.fn() }));

const tables = (): Record<string, Record<string, unknown>[]> => ({
  foretag_reconcile_queue: [],
  doc_share_revocations: g.revocations,
  meeting_doc_shares: g.shares,
  meetings: g.meetings,
});

/** A tiny PostgREST-shaped builder over the arrays above (eq / in / is / not on plain columns). */
function builder(table: string) {
  const filters: unknown[][] = [];
  let op: "select" | "update" | "delete" = "select";
  let values: Record<string, unknown> = {};
  const b: Record<string, unknown> = {};
  for (const name of ["select", "eq", "in", "is", "not", "order", "limit", "or"]) b[name] = (...a: unknown[]) => (filters.push([name, ...a]), b);
  b.update = (v: Record<string, unknown>) => ((op = "update"), (values = v), b);
  b.delete = () => ((op = "delete"), b);
  b.upsert = async (rows: unknown, opts: unknown) => (g.upserts.push({ table, rows, opts }), { error: null });
  const match = (row: Record<string, unknown>) =>
    filters.every(([f, col, val, more]) => {
      if (f === "eq") return row[col as string] === val;
      if (f === "in") return (val as unknown[]).includes(row[col as string]);
      if (f === "is") return (row[col as string] ?? null) === val;
      if (f === "not") return (row[col as string] ?? null) !== more;
      return true;
    });
  b.then = (resolve: (v: unknown) => unknown) => {
    const rows = tables()[table] ?? [];
    if (op === "update") g.updates.push({ table, values, filters });
    if (op === "delete") g.deletes.push({ table, filters });
    return resolve({ data: op === "select" ? rows.filter(match) : null, error: null });
  };
  return b;
}

vi.mock("@/lib/supabase/admin", () => ({
  supabaseAdmin: () => ({
    from: builder,
    rpc: async (name: string) =>
      name === "foretag_viewer_ids"
        ? g.viewersError
          ? { data: null, error: { message: "down" } }
          : { data: g.viewersSeq?.length ? g.viewersSeq.shift()! : g.viewers, error: null }
        : { data: null, error: null },
    auth: { admin: { getUserById: async (id: string) => ({ data: { user: { email: `${id}@ekdala.test` } } }) } },
  }),
}));

const { drainForetagQueues } = await import("./reconcile");

const queued = (over: Record<string, unknown> = {}) => ({
  id: "r1",
  doc_id: "doc1",
  owner_user_id: "starter",
  permission_id: "perm-anna",
  attempts: 0,
  org_id: "org1",
  drive_account_sub: null,
  blocked_at: "2026-11-28T10:00:00Z",
  meeting_id: "m1",
  user_id: "anna",
  ...over,
});

beforeEach(() => {
  g.revocations = [];
  g.shares = [];
  g.meetings = [{ id: "m1", doc_id: "doc1", org_id: "org1" }];
  g.viewers = ["starter"];
  g.viewersSeq = null;
  g.viewersError = false;
  g.revoke.mockReset();
  g.revoke.mockResolvedValue(undefined);
  g.updates = [];
  g.deletes = [];
  g.upserts = [];
});

describe("(a) a queued revocation re-checks the person at run time", () => {
  it("Anna rejoined and may see the meeting again: her access is kept, the queue row goes and her share is ours again", async () => {
    g.revocations = [queued()];
    g.viewers = ["starter", "anna"];
    const r = await drainForetagQueues();
    expect(g.revoke).not.toHaveBeenCalled();
    expect(r).toMatchObject({ revocations: 0, kept: 1 });
    expect(g.deletes).toContainEqual({ table: "doc_share_revocations", filters: [["eq", "id", "r1"]] });
    // Restored by this permission id and not "preexisting", so her next leave removes it again.
    expect(g.upserts).toEqual([
      {
        table: "meeting_doc_shares",
        rows: { meeting_id: "m1", user_id: "anna", permission_id: "perm-anna", preexisting: false, email: "anna@ekdala.test" },
        opts: { onConflict: "meeting_id,user_id" },
      },
    ]);
  });

  it("left again in the moment the share row was restored: the row is undone and the access revoked", async () => {
    g.revocations = [queued()];
    // Entitled at the first check, gone by the check after the restore.
    g.viewersSeq = [["starter", "anna"], ["starter"]];
    const r = await drainForetagQueues();
    expect(g.upserts).toHaveLength(1);
    expect(g.deletes).toContainEqual({ table: "meeting_doc_shares", filters: [["eq", "meeting_id", "m1"], ["eq", "user_id", "anna"], ["eq", "permission_id", "perm-anna"]] });
    expect(g.revoke).toHaveBeenCalledWith({}, "doc1", "perm-anna");
    expect(r).toMatchObject({ revocations: 1, kept: 0 });
  });

  it("rejoined, and the re-share was recorded as theirs from before (no id): it becomes ours by the queued id", async () => {
    g.revocations = [queued()];
    g.viewers = ["starter", "anna"];
    g.shares = [{ meeting_id: "m1", user_id: "anna", permission_id: null, preexisting: true }];
    await drainForetagQueues();
    expect(g.revoke).not.toHaveBeenCalled();
    expect(g.upserts).toHaveLength(1);
    expect(g.upserts[0].rows).toMatchObject({ permission_id: "perm-anna", preexisting: false });
  });

  it("rejoined with access tracked by another permission (a new address): the old queued one is revoked, the new one untouched", async () => {
    g.revocations = [queued()];
    g.viewers = ["starter", "anna"];
    g.shares = [{ meeting_id: "m1", user_id: "anna", permission_id: "perm-anna-new", preexisting: false }];
    await drainForetagQueues();
    expect(g.revoke).toHaveBeenCalledWith({}, "doc1", "perm-anna");
    expect(g.upserts).toEqual([]);
  });

  it("rejoined and already tracked by this very permission: kept, nothing rewritten", async () => {
    g.revocations = [queued()];
    g.viewers = ["starter", "anna"];
    g.shares = [{ meeting_id: "m1", user_id: "anna", permission_id: "perm-anna", preexisting: false }];
    const r = await drainForetagQueues();
    expect(g.revoke).not.toHaveBeenCalled();
    expect(g.upserts).toEqual([]);
    expect(r).toMatchObject({ kept: 1 });
  });

  it("still gone (not a member, or can't see the meeting): revoked as before", async () => {
    g.revocations = [queued()];
    const r = await drainForetagQueues();
    expect(g.revoke).toHaveBeenCalledWith({}, "doc1", "perm-anna");
    expect(r).toMatchObject({ revocations: 1, kept: 0 });
    expect(g.upserts).toEqual([]);
  });

  it("the check fails: nothing is revoked this run (never blind), the row waits", async () => {
    g.revocations = [queued()];
    g.viewersError = true;
    const r = await drainForetagQueues();
    expect(g.revoke).not.toHaveBeenCalled();
    expect(r).toMatchObject({ revocations: 0, kept: 0 });
    expect(g.deletes).toEqual([]);
  });

  it("an older row without a person: a share recorded since with the same permission id on that Doc keeps the access", async () => {
    g.revocations = [queued({ meeting_id: null, user_id: null })];
    g.shares = [{ meeting_id: "m1", user_id: "anna-new", permission_id: "perm-anna", preexisting: false }];
    const r = await drainForetagQueues();
    expect(g.revoke).not.toHaveBeenCalled();
    expect(r).toMatchObject({ kept: 1 });
  });

  it("an older row without a person and no new share: revoked", async () => {
    g.revocations = [queued({ meeting_id: null, user_id: null })];
    g.shares = [{ meeting_id: "m1", user_id: "erik", permission_id: "perm-erik", preexisting: false }];
    await drainForetagQueues();
    expect(g.revoke).toHaveBeenCalledWith({}, "doc1", "perm-anna");
  });
});

describe("(b) a revocation that keeps failing for another reason is flagged, never dropped", () => {
  it("the fifth failure sets blocked_at (and the förening) instead of deleting the row", async () => {
    g.revocations = [queued({ attempts: 4, blocked_at: null, org_id: null, meeting_id: null, user_id: null })];
    g.revoke.mockRejectedValue(new Error("Google: 500"));
    await drainForetagQueues();
    expect(g.deletes.filter((d) => d.table === "doc_share_revocations")).toEqual([]);
    expect(g.updates).toEqual([{ table: "doc_share_revocations", values: { attempts: 5, blocked_at: expect.any(String), org_id: "org1" }, filters: [["eq", "id", "r1"]] }]);
  });

  it("before the fifth: only the attempt is counted", async () => {
    g.revocations = [queued({ attempts: 1, blocked_at: null })];
    g.revoke.mockRejectedValue(new Error("Google: 500"));
    await drainForetagQueues();
    expect(g.updates).toEqual([{ table: "doc_share_revocations", values: { attempts: 2 }, filters: [["eq", "id", "r1"]] }]);
  });

  it("already flagged and failing again: kept, still flagged, the attempt counted", async () => {
    g.revocations = [queued({ attempts: 7 })];
    g.revoke.mockRejectedValue(new Error("Google: 500"));
    await drainForetagQueues();
    expect(g.deletes.filter((d) => d.table === "doc_share_revocations")).toEqual([]);
    expect(g.updates).toEqual([{ table: "doc_share_revocations", values: { attempts: 8 }, filters: [["eq", "id", "r1"]] }]);
  });
});
