import { describe, expect, it, vi } from "vitest";
import type { OAuth2Client } from "google-auth-library";
import type { SupabaseClient } from "@supabase/supabase-js";
const env = vi.hoisted(() => ({ KILL_SWITCH: false }));
vi.mock("@/lib/env", () => ({ getEnv: () => env }));
const { exportMeetingToGoogle, retryGoogleExport } = await import("@/lib/export/google");
type GoogleExportDeps = import("@/lib/export/google").GoogleExportDeps;

// "Spara i Google Docs" (PR D, 0094): the one export at the end, against an in-memory database and
// fake Google calls. Fictional orgs and lines only.

type Row = Record<string, unknown>;

const ORG_A = "aaaaaaaa-0000-4000-8000-000000000001";
const ORG_B = "bbbbbbbb-0000-4000-8000-000000000002";
const MEETING = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";

/** A tiny PostgREST-shaped store: select/eq/maybeSingle, update/eq, and the claim RPC (0094's rule). */
function fakeDb(tables: Record<string, Row[]>, opts: { failUpdate?: () => boolean } = {}) {
  const query = (table: string) => {
    const filters: [string, unknown][] = [];
    const preds: ((r: Row) => boolean)[] = [];
    let patch: Row | null = null;
    const rows = () => (tables[table] ?? []).filter((r) => filters.every(([c, v]) => r[c] === v) && preds.every((p) => p(r)));
    const run = () => {
      if (patch) {
        if (opts.failUpdate?.()) return { data: null, error: { message: "update failed" } };
        for (const r of rows()) Object.assign(r, patch);
        return { data: null, error: null };
      }
      return { data: rows().map((r) => ({ ...r })), error: null };
    };
    const b = {
      select: () => b,
      update: (values: Row) => ((patch = values), b),
      eq: (c: string, v: unknown) => (filters.push([c, v]), b),
      or: (expr: string) => {
        // Only the clearing's shape: status failed, or pending with an old google_export_at.
        const stale = /google_export_at\.lt\.([^)]+)\)/.exec(expr)?.[1];
        preds.push((r) => r.google_export_status === "failed" || (r.google_export_status === "pending" && !!stale && String(r.google_export_at) < stale));
        return b;
      },
      maybeSingle: async () => ({ data: rows()[0] ? { ...rows()[0] } : null, error: null }),
      then: (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) => Promise.resolve(run()).then(ok, ko),
    };
    return b;
  };
  return {
    from: query,
    rpc: async (fn: string, args: { p_meeting_id: string }) => {
      if (fn !== "claim_google_export") throw new Error(fn);
      const m = (tables.meetings ?? []).find((r) => r.id === args.p_meeting_id);
      const stale = m?.google_export_status === "pending" && Date.now() - Date.parse(String(m.google_export_at)) > 10 * 60_000;
      const free = m && m.status === "done" && (m.google_export_status == null || m.google_export_status === "failed" || stale);
      if (!free) return { data: false, error: null };
      m.google_export_status = "pending";
      m.google_export_at = new Date().toISOString();
      return { data: true, error: null };
    },
  } as unknown as SupabaseClient;
}

function setup(over: { org?: Row; meeting?: Row; account?: Row | null; member?: Row | null } = {}) {
  const tables: Record<string, Row[]> = {
    orgs: [
      { id: ORG_A, name: "Kafé Lärkan", kind: "forening", google_export: true, meeting_folder_id: "folder-a", ...over.org },
      { id: ORG_B, name: "Roddklubben", kind: "forening", google_export: true, meeting_folder_id: "folder-b" },
    ],
    meetings: [
      {
        id: MEETING,
        org_id: ORG_A,
        status: "done",
        doc_id: null,
        is_test: false,
        group_id: null,
        private: false,
        started_by: USER,
        started_at: "2026-12-03T17:05:00Z",
        ended_at: "2026-12-03T18:30:00Z",
        title: "Vårfesten",
        layout: "v1",
        format_profile_id: null,
        agenda_outline: null,
        agenda_roles: {},
        agenda_labels: {},
        google_export_status: null,
        google_export_doc_id: null,
        ...over.meeting,
      },
    ],
    note_items: [
      { meeting_id: MEETING, id: "d1", section: "decision", text: "Festen hålls 14 maj.", owner: null, due: null, locked: false, deleted_by_human: false, last_rendered_text: null, range_name: null, position: 0 },
    ],
    people: [],
    org_members: over.member === null ? [] : [{ org_id: ORG_A, user_id: USER, role: "member", ...over.member }],
  };
  const docs: { id: string; folder: string; org: string; trashed: boolean; requests: unknown[] }[] = [];
  const auths: string[] = [];
  let writeFails = false;
  const account =
    over.account === null
      ? null
      : { googleSub: "sub-a", googleEmail: "drive@lärkan.test", connectedBy: USER, folderId: "folder-a", lostAt: null, updatedAt: "2026-12-01", ...over.account };
  const deps: GoogleExportDeps = {
    admin: () => fakeDb(tables),
    orgAuth: vi.fn(async (orgId: string, sub: string) => {
      auths.push(`${orgId}:${sub}`);
      return { org: orgId } as unknown as OAuth2Client;
    }),
    driveAccount: vi.fn(async (orgId: string) => (orgId === ORG_A ? (account as never) : null)),
    writableFolder: vi.fn(async (_auth: OAuth2Client, folderId: string) => ({ id: folderId, sharedDrive: false })),
    createDoc: vi.fn(async (auth: OAuth2Client, folder: { id: string }) => {
      const id = `doc-${docs.length + 1}`;
      docs.push({ id, folder: folder.id, org: (auth as unknown as { org: string }).org, trashed: false, requests: [] });
      return id;
    }),
    writeDoc: vi.fn(async (_auth: OAuth2Client, docId: string, requests: (tabId: string) => unknown[]) => {
      if (writeFails) throw new Error("Docs 500");
      docs.find((d) => d.id === docId)!.requests = requests("t.0");
    }),
    trashDoc: vi.fn(async (_auth: OAuth2Client, docId: string) => {
      docs.find((d) => d.id === docId)!.trashed = true;
    }),
  };
  return { tables, deps, docs, auths, meeting: () => tables.meetings[0], failWrites: (on: boolean) => (writeFails = on) };
}

const live = <D extends { trashed: boolean }>(docs: D[]) => docs.filter((d) => !d.trashed);

describe("exportMeetingToGoogle", () => {
  it("setting off (the default): nothing is exported, no Google call", async () => {
    const s = setup({ org: { google_export: false } });
    expect(await exportMeetingToGoogle(MEETING, s.deps)).toBe("skipped");
    expect(s.deps.driveAccount).not.toHaveBeenCalled();
    expect(s.deps.createDoc).not.toHaveBeenCalled();
    expect(s.meeting().google_export_status).toBeNull();
  });

  it("on: exactly one Doc, in the org's own meeting folder, made with the org's own Drive account; never again", async () => {
    const s = setup();
    expect(await exportMeetingToGoogle(MEETING, s.deps)).toBe("done");
    expect(s.docs).toHaveLength(1);
    expect(s.docs[0]).toMatchObject({ folder: "folder-a", org: ORG_A, trashed: false });
    expect(s.auths).toEqual([`${ORG_A}:sub-a`]);
    expect(JSON.stringify(s.docs[0].requests)).toContain("Festen hålls 14 maj.");
    expect(s.meeting()).toMatchObject({ google_export_status: "done", google_export_doc_id: "doc-1" });
    // The cron's next end attempt, a double click: still one Doc.
    expect(await exportMeetingToGoogle(MEETING, s.deps)).toBe("skipped");
    expect(s.docs).toHaveLength(1);
  });

  it("two attempts at once: one claim, one Doc", async () => {
    const s = setup();
    const results = await Promise.all([exportMeetingToGoogle(MEETING, s.deps), exportMeetingToGoogle(MEETING, s.deps)]);
    expect(results.sort()).toEqual(["busy", "done"]);
    expect(s.docs).toHaveLength(1);
  });

  it("never another org's Drive or folder: the account must be the meeting's org's, connected to its folder", async () => {
    // The org's account picked another folder than the org's meeting folder: no Doc anywhere.
    const elsewhere = setup({ account: { folderId: "folder-b" } });
    expect(await exportMeetingToGoogle(MEETING, elsewhere.deps)).toBe("failed");
    expect(elsewhere.deps.orgAuth).not.toHaveBeenCalled();
    expect(elsewhere.docs).toHaveLength(0);
    expect(elsewhere.meeting().google_export_status).toBe("failed");
    // No account at all (the starter's own grant is never used instead).
    const none = setup({ account: null });
    expect(await exportMeetingToGoogle(MEETING, none.deps)).toBe("failed");
    expect(none.docs).toHaveLength(0);
    // A lost account.
    const lost = setup({ account: { lostAt: "2026-12-02" } });
    expect(await exportMeetingToGoogle(MEETING, lost.deps)).toBe("failed");
    expect(lost.docs).toHaveLength(0);
    // The org is read from the meeting row only: a meeting of org B uses org B's (absent) account.
    const other = setup({ meeting: { org_id: ORG_B } });
    expect(await exportMeetingToGoogle(MEETING, other.deps)).toBe("failed");
    expect(other.deps.driveAccount).toHaveBeenCalledWith(ORG_B);
    expect(other.auths).toEqual([]);
    expect(other.docs).toHaveLength(0);
  });

  it("an org with the tree on (groups): never exported, even a meeting for the whole org", async () => {
    for (const org of [{ groups_enabled: true }, { kind: "foretag" }]) {
      const s = setup({ org });
      expect(await exportMeetingToGoogle(MEETING, s.deps), JSON.stringify(org)).toBe("skipped");
      expect(s.deps.driveAccount).not.toHaveBeenCalled();
      expect(s.docs).toHaveLength(0);
    }
  });

  it("the kill switch: nothing is exported", async () => {
    const s = setup();
    env.KILL_SWITCH = true;
    try {
      expect(await exportMeetingToGoogle(MEETING, s.deps)).toBe("skipped");
    } finally {
      env.KILL_SWITCH = false;
    }
    expect(s.docs).toHaveLength(0);
  });

  it("a Doc whose trash fails keeps its id stored; the next attempt trashes it first, then makes one", async () => {
    const s = setup();
    s.failWrites(true);
    (s.deps.trashDoc as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("Drive 503"));
    expect(await exportMeetingToGoogle(MEETING, s.deps)).toBe("failed");
    expect(s.meeting()).toMatchObject({ google_export_status: "failed", google_export_doc_id: "doc-1" });
    s.failWrites(false);
    expect(await exportMeetingToGoogle(MEETING, s.deps)).toBe("done");
    expect(s.docs.find((d) => d.id === "doc-1")?.trashed).toBe(true);
    expect(live(s.docs)).toHaveLength(1);
    // The leftover can't be trashed: no new Doc either.
    const t = setup({ meeting: { google_export_status: "failed", google_export_doc_id: "doc-old" } });
    t.docs.push({ id: "doc-old", folder: "folder-a", org: ORG_A, trashed: false, requests: [] });
    (t.deps.trashDoc as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("Drive 503"));
    expect(await exportMeetingToGoogle(MEETING, t.deps)).toBe("failed");
    expect(t.deps.createDoc).not.toHaveBeenCalled();
    expect(t.meeting()).toMatchObject({ google_export_status: "failed", google_export_doc_id: "doc-old" });
  });

  it("a leftover Doc deleted for good (404) or out of reach (403) counts as gone: one new Doc, never stuck", async () => {
    for (const status of [404, 403]) {
      const t = setup({ meeting: { google_export_status: "failed", google_export_doc_id: "doc-old" } });
      (t.deps.trashDoc as ReturnType<typeof vi.fn>).mockRejectedValueOnce(Object.assign(new Error("gone"), { code: status, response: { status } }));
      expect(await exportMeetingToGoogle(MEETING, t.deps), String(status)).toBe("done");
      expect(live(t.docs)).toHaveLength(1);
      expect(t.meeting()).toMatchObject({ google_export_status: "done", google_export_doc_id: live(t.docs)[0].id });
    }
    // A 500 is not gone: no new Doc.
    const u = setup({ meeting: { google_export_status: "failed", google_export_doc_id: "doc-old" } });
    (u.deps.trashDoc as ReturnType<typeof vi.fn>).mockRejectedValueOnce(Object.assign(new Error("Drive 500"), { code: 500 }));
    expect(await exportMeetingToGoogle(MEETING, u.deps)).toBe("failed");
    expect(u.deps.createDoc).not.toHaveBeenCalled();
  });

  it("setting turned off after a failure: the failure is cleared (no Försök igen forever); a running attempt is left alone", async () => {
    const s = setup({ org: { google_export: false }, meeting: { google_export_status: "failed" } });
    expect(await exportMeetingToGoogle(MEETING, s.deps)).toBe("skipped");
    expect(s.meeting().google_export_status).toBeNull();
    const running = setup({ org: { google_export: false }, meeting: { google_export_status: "pending", google_export_at: new Date().toISOString() } });
    expect(await exportMeetingToGoogle(MEETING, running.deps)).toBe("skipped");
    expect(running.meeting().google_export_status).toBe("pending");
  });

  it("no meeting folder: failed, nothing created", async () => {
    const s = setup({ org: { meeting_folder_id: null } });
    expect(await exportMeetingToGoogle(MEETING, s.deps)).toBe("failed");
    expect(s.docs).toHaveLength(0);
  });

  it("a group's meeting, a Privat möte, a Testmöte, a running meeting and an old meeting with its own Doc are never exported", async () => {
    for (const meeting of [{ group_id: "g1" }, { private: true }, { is_test: true }, { status: "live" }, { doc_id: "old-live-doc" }]) {
      const s = setup({ meeting });
      expect(await exportMeetingToGoogle(MEETING, s.deps), JSON.stringify(meeting)).toBe("skipped");
      expect(s.docs).toHaveLength(0);
      expect(s.meeting().google_export_status).toBeNull();
    }
    const privat = setup({ org: { kind: "privat" } });
    expect(await exportMeetingToGoogle(MEETING, privat.deps)).toBe("skipped");
  });

  it("an attempt that died mid-write (a stale pending with its Doc's id): the next one trashes that Doc and makes one", async () => {
    const s = setup({ meeting: { google_export_status: "pending", google_export_at: new Date(Date.now() - 11 * 60_000).toISOString(), google_export_doc_id: "doc-dead" } });
    s.docs.push({ id: "doc-dead", folder: "folder-a", org: ORG_A, trashed: false, requests: [] });
    expect(await exportMeetingToGoogle(MEETING, s.deps)).toBe("done");
    expect(s.docs.find((d) => d.id === "doc-dead")?.trashed).toBe(true);
    expect(live(s.docs)).toHaveLength(1);
    expect(s.meeting()).toMatchObject({ google_export_status: "done", google_export_doc_id: live(s.docs)[0].id });
    // A fresh pending (an attempt still writing) is never taken over.
    const busy = setup({ meeting: { google_export_status: "pending", google_export_at: new Date().toISOString() } });
    expect(await exportMeetingToGoogle(MEETING, busy.deps)).toBe("busy");
    expect(busy.docs).toHaveLength(0);
  });

  it("too little time left in the end attempt: no Doc is started, the page offers Försök igen", async () => {
    const s = setup();
    expect(await exportMeetingToGoogle(MEETING, s.deps, { deadlineAt: new Date(Date.now() + 5_000) })).toBe("failed");
    expect(s.docs).toHaveLength(0);
    expect(s.meeting().google_export_status).toBe("failed");
  });

  it("a failed write: the half-written Doc is trashed, the meeting is marked failed; the retry makes one Doc", async () => {
    const s = setup();
    s.failWrites(true);
    expect(await exportMeetingToGoogle(MEETING, s.deps)).toBe("failed");
    expect(s.docs).toHaveLength(1);
    expect(live(s.docs)).toHaveLength(0);
    expect(s.meeting()).toMatchObject({ google_export_status: "failed", google_export_doc_id: null });
    s.failWrites(false);
    expect(await exportMeetingToGoogle(MEETING, s.deps)).toBe("done");
    expect(live(s.docs)).toHaveLength(1);
    expect(s.meeting().google_export_doc_id).toBe(live(s.docs)[0].id);
  });
});

describe("retryGoogleExport (Försök igen)", () => {
  it("a member retries a failed export: done, with the Doc", async () => {
    const s = setup({ meeting: { google_export_status: "failed" } });
    const res = await retryGoogleExport(fakeDb(s.tables), USER, MEETING, s.deps);
    expect(res).toEqual({ ok: true, status: "done", docId: "doc-1" });
    expect(s.docs).toHaveLength(1);
  });

  it("a stale pending counts as failed (the page shows the retry), a fresh one doesn't", async () => {
    const stale = setup({ meeting: { google_export_status: "pending", google_export_at: new Date(Date.now() - 11 * 60_000).toISOString() } });
    expect(await retryGoogleExport(fakeDb(stale.tables), USER, MEETING, stale.deps)).toMatchObject({ ok: true, status: "done" });
    const fresh = setup({ meeting: { google_export_status: "pending", google_export_at: new Date().toISOString() } });
    expect(await retryGoogleExport(fakeDb(fresh.tables), USER, MEETING, fresh.deps)).toEqual({ ok: false, error: "not_failed" });
  });

  it("a retry after the setting was turned off clears the failure (status none)", async () => {
    const s = setup({ org: { google_export: false }, meeting: { google_export_status: "failed" } });
    expect(await retryGoogleExport(fakeDb(s.tables), USER, MEETING, s.deps)).toEqual({ ok: true, status: "none", docId: null });
    expect(s.docs).toHaveLength(0);
  });

  it("only after a failure; never for a guest or an outsider", async () => {
    const fresh = setup();
    expect(await retryGoogleExport(fakeDb(fresh.tables), USER, MEETING, fresh.deps)).toEqual({ ok: false, error: "not_failed" });
    const guest = setup({ meeting: { google_export_status: "failed", started_by: null }, member: null });
    expect(await retryGoogleExport(fakeDb(guest.tables), USER, MEETING, guest.deps)).toEqual({ ok: false, error: "not_found" });
    expect(guest.docs).toHaveLength(0);
    expect(await retryGoogleExport(fakeDb(guest.tables), USER, "not-a-uuid", guest.deps)).toEqual({ ok: false, error: "not_found" });
  });
});
