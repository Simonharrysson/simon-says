import { describe, expect, it, vi } from "vitest";

// PR D: Förbered möte writes an agenda Doc, and no org keeps live Google Docs. savePrepared itself
// refuses (so MCP's prepare_agenda, which calls it directly, can't write one either).

const o = vi.hoisted(() => ({ kind: "forening" }));
vi.mock("@/lib/db/orgs", () => ({
  getOrg: vi.fn(async (_db: unknown, id: string) => ({ id, name: "Kafé Lärkan", kind: o.kind, doc_mode: "drive" })),
  myRole: vi.fn(async () => "admin"),
}));
const docs = vi.hoisted(() => ({ calls: 0 }));
vi.mock("@/lib/google/drive-account", () => ({
  creationAuth: vi.fn(async () => {
    docs.calls++;
    throw new Error("no Google in this test");
  }),
}));

const { savePrepared } = await import("./prepare");

describe("savePrepared after PR D", () => {
  it("refuses for a förening in Drive mode too, before any Google call", async () => {
    const res = await savePrepared({} as never, { id: "u1" }, "aaaaaaaa-0000-4000-8000-000000000001", { type: "veckomote", date: "2099-01-01", time: null, items: [] } as never);
    expect(res).toMatchObject({ ok: false, error: "needs_drive", status: 409 });
    expect(docs.calls).toBe(0);
  });

  it("refuses a Privat space too (no path reaches the old Drive code), before any Google call", async () => {
    o.kind = "privat";
    const res = await savePrepared({} as never, { id: "u-no-drive" }, "aaaaaaaa-0000-4000-8000-000000000002", { type: "veckomote", date: "2099-01-01", time: null, items: [] } as never);
    expect(res).toMatchObject({ ok: false, error: "needs_drive", status: 409 });
    expect(docs.calls).toBe(0);
  });
});
