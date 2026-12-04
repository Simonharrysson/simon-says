import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useTestEnv } from "@/test/env";

useTestEnv();

// A user who signed in with identity only (no Drive token at all, since 2026-12-04) reaching the
// protocol import's Drive reads: never a dead end ("log in again" no longer helps), always
// `drive_consent`, which the browser answers with Google's drive.file consent.

const ORG = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const DOC = "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789";
const reads = vi.hoisted(() => ({ calls: 0 }));

vi.mock("@/lib/google/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/google/client")>();
  return {
    ...real,
    // The real error a missing google_tokens row gives.
    getGoogleAuth: async (userId: string) => {
      throw new real.GoogleAuthLostError(userId, "no stored refresh token");
    },
    getImportGoogleAuth: async () => ({}),
  };
});
vi.mock("@/lib/supabase/admin", () => ({ supabaseAdmin: () => ({}) }));
vi.mock("@/lib/history/store", () => ({
  ownDocIds: async () => new Set<string>(),
  transcriptTabIds: async () => new Set<string>(),
  historySummary: async () => ({ count: 0 }),
  saveImportedProtocol: vi.fn(),
  setProtocolSubject: vi.fn(),
}));
vi.mock("@/lib/history/read-doc", () => ({
  readProtocolDoc: async () => (reads.calls++, {}),
  fileCreatedDate: async () => null,
  googleStatus: () => undefined,
}));
vi.mock("@/lib/history/read-picked", () => ({ readPickedDocs: async () => (reads.calls++, []) }));
vi.mock("@/lib/db/orgs", () => ({ myRole: async () => "admin" }));

const chain = (result: unknown) => {
  const b: Record<string, unknown> = {};
  for (const k of ["select", "eq", "in"]) b[k] = () => b;
  b.then = (resolve: (v: unknown) => unknown) => resolve(result);
  return b;
};
const db = {
  auth: { getUser: async () => ({ data: { user: { id: "u-new" } } }) },
  from: (table: string) => chain(table === "people" ? { data: [], error: null } : { count: 0, data: [], error: null }),
};
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => db }));

beforeEach(() => {
  reads.calls = 0;
});

describe("no Drive token of their own (signed in with identity only)", () => {
  it("importOneSection: drive_consent, nothing read", async () => {
    const { importOneSection } = await import("./import-one");
    const r = await importOneSection(db as never, { userId: "u-new", orgId: ORG, docId: DOC, section: 0, sections: 1, viaListing: false, audience: null });
    expect(r).toEqual({ ok: false, error: "drive_consent", status: 401, message: "Simon Says behöver åtkomst till filerna du väljer i Google Drive." });
    expect(reads.calls).toBe(0);
  });

  it("POST history/estimate: 401 drive_consent, nothing read", async () => {
    const { POST } = await import("@/app/api/orgs/[id]/history/estimate/route");
    const res = await POST(new NextRequest(`https://example.com/api/orgs/${ORG}/history/estimate`, { method: "POST", body: JSON.stringify({ docIds: [DOC] }) }), { params: Promise.resolve({ id: ORG }) });
    expect(res.status).toBe(401);
    expect((await res.json()).error).toBe("drive_consent");
    expect(reads.calls).toBe(0);
  });
});
