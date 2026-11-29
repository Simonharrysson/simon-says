import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

const m = vi.hoisted(() => ({
  deleteMeeting: vi.fn(),
  trashDoc: vi.fn(),
  getGoogleAuth: vi.fn(),
  orgDriveClient: vi.fn(),
  row: null as Record<string, unknown> | null,
  others: 0,
  preparedDeletes: [] as unknown[][],
}));

vi.mock("@/lib/db/orgs", () => ({ deleteMeeting: m.deleteMeeting }));
vi.mock("@/lib/docs/create", () => ({ trashDoc: m.trashDoc }));
vi.mock("@/lib/google/client", () => ({ getGoogleAuth: m.getGoogleAuth }));
vi.mock("@/lib/google/drive-account", () => ({ orgDriveClient: m.orgDriveClient }));
vi.mock("@/lib/supabase/admin", () => ({
  supabaseAdmin: () => ({
    from: (table: string) => {
      if (table === "prepared_agendas") {
        return {
          delete: () => {
            const args: unknown[] = [];
            const q = {
              eq: (...a: unknown[]) => {
                args.push(a);
                if (args.length === 2) {
                  m.preparedDeletes.push(args);
                  return Promise.resolve({ error: null });
                }
                return q;
              },
            };
            return q;
          },
        };
      }
      return {
        select: (_cols: string, opts?: { head?: boolean }) =>
          opts?.head
            ? { eq: () => ({ neq: async () => ({ count: m.others, error: null }) }) }
            : { eq: () => ({ maybeSingle: async () => ({ data: m.row, error: null }) }) },
      };
    },
  }),
}));

const { deleteMeetingWithDoc } = await import("./delete");

const db = {} as SupabaseClient;
const STARTER = { who: "starter" };
const DELETER = { who: "deleter" };
const ORG_ACCOUNT = { who: "org" };

beforeEach(() => {
  m.deleteMeeting.mockReset().mockResolvedValue("deleted");
  m.trashDoc.mockReset().mockResolvedValue(undefined);
  m.getGoogleAuth.mockReset().mockImplementation(async (id: string) => (id === "u-starter" ? STARTER : DELETER));
  m.orgDriveClient.mockReset().mockResolvedValue(ORG_ACCOUNT);
  m.row = { id: "m1", org_id: "o1", started_by: "u-starter", doc_id: "doc1", agenda_doc: false, app_created_doc: true, drive_account_sub: null };
  m.others = 0;
  m.preparedDeletes = [];
});

describe("deleteMeetingWithDoc", () => {
  it("trashes the Doc with the starter's grant once the meeting is deleted", async () => {
    expect(await deleteMeetingWithDoc(db, "u-admin", "m1")).toEqual({ result: "deleted", doc: "trashed" });
    expect(m.deleteMeeting).toHaveBeenCalledWith(db, "m1");
    expect(m.trashDoc).toHaveBeenCalledTimes(1);
    expect(m.trashDoc).toHaveBeenCalledWith(STARTER, "doc1");
    // Its prepared agenda (if any) goes with it.
    expect(m.preparedDeletes).toEqual([[["org_id", "o1"], ["doc_id", "doc1"]]]);
  });

  it("uses the förening's Drive account (0070) when the Doc records it, and no other account", async () => {
    m.row = { ...m.row, drive_account_sub: "sub-1" };
    expect((await deleteMeetingWithDoc(db, "u-admin", "m1")).doc).toBe("trashed");
    expect(m.orgDriveClient).toHaveBeenCalledWith("o1", "sub-1");
    expect(m.trashDoc).toHaveBeenCalledWith(ORG_ACCOUNT, "doc1");
    expect(m.getGoogleAuth).not.toHaveBeenCalled();

    m.trashDoc.mockClear();
    m.orgDriveClient.mockRejectedValue(new Error("förening Drive account: replaced or lost"));
    expect(await deleteMeetingWithDoc(db, "u-admin", "m1")).toEqual({ result: "deleted", doc: "failed" });
    expect(m.trashDoc).not.toHaveBeenCalled();
    expect(m.getGoogleAuth).not.toHaveBeenCalled();
  });

  it("falls back to the deleting admin's grant when the starter's is lost or gone", async () => {
    m.getGoogleAuth.mockImplementation(async (id: string) => {
      if (id === "u-starter") throw new Error("google auth lost");
      return DELETER;
    });
    expect((await deleteMeetingWithDoc(db, "u-admin", "m1")).doc).toBe("trashed");
    expect(m.trashDoc).toHaveBeenCalledWith(DELETER, "doc1");

    m.trashDoc.mockClear();
    m.row = { ...m.row, started_by: null };
    expect((await deleteMeetingWithDoc(db, "u-admin", "m1")).doc).toBe("trashed");
    expect(m.trashDoc).toHaveBeenCalledWith(DELETER, "doc1");
  });

  it("still deletes the meeting when the trash fails, and says so", async () => {
    m.trashDoc.mockRejectedValue(new Error("File not found: doc1."));
    expect(await deleteMeetingWithDoc(db, "u-admin", "m1")).toEqual({ result: "deleted", doc: "failed" });
    expect(m.deleteMeeting).toHaveBeenCalledTimes(1);
    expect(m.preparedDeletes).toEqual([]);
  });

  it("never touches Drive when the delete is refused (who may delete is unchanged)", async () => {
    for (const result of ["forbidden", "active", "not_found"] as const) {
      m.deleteMeeting.mockResolvedValue(result);
      expect(await deleteMeetingWithDoc(db, "u-member", "m1")).toEqual({ result, doc: "none" });
    }
    expect(m.trashDoc).not.toHaveBeenCalled();
    expect(m.getGoogleAuth).not.toHaveBeenCalled();
  });

  it("keeps a Doc Simon Says did not create, or one another meeting uses", async () => {
    m.row = { ...m.row, agenda_doc: true, app_created_doc: false };
    expect((await deleteMeetingWithDoc(db, "u-admin", "m1")).doc).toBe("kept");
    m.row = { ...m.row, agenda_doc: true, app_created_doc: true };
    m.others = 1;
    expect((await deleteMeetingWithDoc(db, "u-admin", "m1")).doc).toBe("kept");
    expect(m.trashDoc).not.toHaveBeenCalled();
  });

  it("a Doc-less meeting: deleted, nothing to trash", async () => {
    m.row = { ...m.row, doc_id: null };
    expect(await deleteMeetingWithDoc(db, "u-admin", "m1")).toEqual({ result: "deleted", doc: "none" });
    expect(m.trashDoc).not.toHaveBeenCalled();
  });
});
