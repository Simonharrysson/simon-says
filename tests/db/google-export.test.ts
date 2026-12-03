import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { OAuth2Client } from "google-auth-library";
import { testEnv } from "@/test/env";
import { adminClient, createTestUser, hasLocalSupabase, type TestUser } from "@/test/local-supabase";

// "Spara i Google Docs" (0094) against the real database: the setting is the admins', the claim is
// the server's and gives one export per meeting, and one export run end to end with fake Google
// calls (the org's own account and folder only). Fictional data.

describe.skipIf(!hasLocalSupabase)("Google Docs export (0094)", () => {
  let admin: TestUser;
  let member: TestUser;
  let orgId: string;
  let exportMeetingToGoogle: typeof import("@/lib/export/google").exportMeetingToGoogle;

  beforeAll(async () => {
    Object.assign(process.env, testEnv, {
      SUPABASE_URL: process.env.LOCAL_SUPABASE_API_URL,
      SUPABASE_ANON_KEY: process.env.LOCAL_SUPABASE_ANON_KEY,
      SUPABASE_SERVICE_ROLE_KEY: process.env.LOCAL_SUPABASE_SERVICE_ROLE_KEY,
    });
    ({ exportMeetingToGoogle } = await import("@/lib/export/google"));
    const { createOrg, joinOrg } = await import("@/lib/db/orgs");
    [admin, member] = await Promise.all([createTestUser("gx-adm"), createTestUser("gx-mem")]);
    const r = await createOrg(admin.db, "Kafé Lärkan");
    if (!r.ok) throw new Error("org");
    orgId = r.id;
    const { data } = await adminClient().from("orgs").select("invite_code").eq("id", orgId).single();
    expect(await joinOrg(member.db, data!.invite_code as string)).toBe(orgId);
  });

  const meeting = async (extra: Record<string, unknown> = {}) => {
    const { data, error } = await adminClient()
      .from("meetings")
      .insert({ org_id: orgId, started_by: admin.id, doc_id: null, notes_tab_id: null, status: "done", started_at: "2026-12-03T17:05:00Z", ended_at: "2026-12-03T18:00:00Z", ...extra })
      .select("id")
      .single();
    if (error) throw new Error(error.message);
    return data!.id as string;
  };
  const claim = async (id: string) => (await adminClient().rpc("claim_google_export", { p_meeting_id: id })).data;

  it("off by default; only an admin turns it on", async () => {
    expect((await member.db.from("orgs").select("google_export").eq("id", orgId).single()).data?.google_export).toBe(false);
    const { data: denied } = await member.db.from("orgs").update({ google_export: true }).eq("id", orgId).select("id");
    expect(denied ?? []).toHaveLength(0);
    const { data: ok, error } = await admin.db.from("orgs").update({ google_export: true }).eq("id", orgId).select("google_export");
    expect(error).toBeNull();
    expect(ok?.[0]?.google_export).toBe(true);
  });

  it("members read the export's state; nobody but the server writes it or claims it", async () => {
    const id = await meeting();
    expect((await member.db.from("meetings").select("google_export_status").eq("id", id).single()).error).toBeNull();
    const { data: denied } = await admin.db.from("meetings").update({ google_export_status: "done" }).eq("id", id).select("id");
    expect(denied ?? []).toHaveLength(0);
    expect((await admin.db.rpc("claim_google_export", { p_meeting_id: id })).error).not.toBeNull();
  });

  it("the claim: once per attempt; a failed one again; a stale pending again; done and a running meeting never", async () => {
    const id = await meeting();
    expect(await claim(id)).toBe(true);
    expect(await claim(id)).toBe(false);
    await adminClient().from("meetings").update({ google_export_status: "failed" }).eq("id", id);
    expect(await claim(id)).toBe(true);
    await adminClient().from("meetings").update({ google_export_at: new Date(Date.now() - 11 * 60_000).toISOString() }).eq("id", id);
    expect(await claim(id)).toBe(true);
    await adminClient().from("meetings").update({ google_export_status: "done", google_export_doc_id: "doc-x" }).eq("id", id);
    expect(await claim(id)).toBe(false);
    const live = await meeting({ status: "live", ended_at: null });
    expect(await claim(live)).toBe(false);
  });

  it("one export end to end: one Doc in the org's own folder with the org's own account, recorded once", async () => {
    await adminClient().from("orgs").update({ google_export: true, meeting_folder_id: "folder-lärkan" }).eq("id", orgId);
    const id = await meeting();
    await adminClient().from("note_items").insert({ meeting_id: id, id: "d1", section: "decision", text: "Vi köper nya flaggor" });
    const created: { folder: string; org: string }[] = [];
    const deps = {
      admin: adminClient,
      orgAuth: vi.fn(async (org: string) => ({ org }) as unknown as OAuth2Client),
      driveAccount: vi.fn(async (org: string) =>
        org === orgId ? { googleSub: "sub-l", googleEmail: "drive@larkan.test", connectedBy: admin.id, folderId: "folder-lärkan", lostAt: null, updatedAt: "2026-12-01" } : null,
      ),
      writableFolder: vi.fn(async (_a: OAuth2Client, folderId: string) => ({ id: folderId, sharedDrive: false })),
      createDoc: vi.fn(async (auth: OAuth2Client, folder: { id: string }) => {
        created.push({ folder: folder.id, org: (auth as unknown as { org: string }).org });
        return `doc-${randomUUID()}`;
      }),
      writeDoc: vi.fn(async () => undefined),
      trashDoc: vi.fn(async () => undefined),
    };
    expect(await exportMeetingToGoogle(id, deps)).toBe("done");
    expect(await exportMeetingToGoogle(id, deps)).toBe("skipped");
    expect(created).toEqual([{ folder: "folder-lärkan", org: orgId }]);
    const { data } = await member.db.from("meetings").select("google_export_status, google_export_doc_id").eq("id", id).single();
    expect(data?.google_export_status).toBe("done");
    expect(data?.google_export_doc_id).toMatch(/^doc-/);
    expect(deps.trashDoc).not.toHaveBeenCalled();
  });

  it("with groups on, a meeting for the whole org is not seen by every member: never exported", async () => {
    await adminClient().from("orgs").update({ google_export: true, meeting_folder_id: "folder-lärkan", groups_enabled: true }).eq("id", orgId);
    try {
      const id = await meeting();
      // The live rule: a plain member doesn't see it (foretag_can_see), so the folder must not either.
      expect(((await member.db.from("meetings").select("id").eq("id", id)).data ?? []).length).toBe(0);
      const createDoc = vi.fn(async () => "doc-never");
      const res = await exportMeetingToGoogle(id, {
        admin: adminClient,
        orgAuth: vi.fn(async () => ({}) as OAuth2Client),
        driveAccount: vi.fn(async () => ({ googleSub: "sub-l", googleEmail: "drive@larkan.test", connectedBy: admin.id, folderId: "folder-lärkan", lostAt: null, updatedAt: "2026-12-01" })),
        writableFolder: vi.fn(async (_a: OAuth2Client, folderId: string) => ({ id: folderId, sharedDrive: false })),
        createDoc,
        writeDoc: vi.fn(async () => undefined),
        trashDoc: vi.fn(async () => undefined),
      });
      expect(res).toBe("skipped");
      expect(createDoc).not.toHaveBeenCalled();
      expect((await adminClient().from("meetings").select("google_export_status").eq("id", id).single()).data?.google_export_status).toBeNull();
    } finally {
      await adminClient().from("orgs").update({ groups_enabled: false }).eq("id", orgId);
    }
  });
});
