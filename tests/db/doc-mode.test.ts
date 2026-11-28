import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { adminClient, createTestUser, hasLocalSupabase, type TestUser } from "@/test/local-supabase";
import { createOrg, joinOrg } from "@/lib/db/orgs";
import { loadOrgMeeting } from "@/lib/home/meeting";

// "Ladda upp" (0074): orgs.doc_mode (admins only) and the private protocol-uploads bucket
// (admins of the org only, names checked). Fictional data.

const BUCKET = "protocol-uploads";
const pdf = () => new Blob([new TextEncoder().encode("%PDF-1.4\n%fictional\n")], { type: "application/pdf" });

async function inviteCode(orgId: string): Promise<string> {
  const { data } = await adminClient().from("orgs").select("invite_code").eq("id", orgId).single();
  return data!.invite_code as string;
}

describe.skipIf(!hasLocalSupabase)("doc mode and protocol uploads (0074)", () => {
  let admin: TestUser;
  let member: TestUser;
  let outsider: TestUser;
  let orgId: string;
  let otherOrg: string;

  beforeAll(async () => {
    [admin, member, outsider] = await Promise.all([createTestUser("dm-adm"), createTestUser("dm-mem"), createTestUser("dm-out")]);
    const r = await createOrg(admin.db, "Hook & Look");
    if (!r.ok) throw new Error("org");
    orgId = r.id;
    expect(await joinOrg(member.db, await inviteCode(orgId))).toBe(orgId);
    const o = await createOrg(outsider.db, "Annan förening");
    if (!o.ok) throw new Error("org");
    otherOrg = o.id;
  });

  it("every org starts in Drive mode; only an admin changes it, to a known mode", async () => {
    const { data } = await member.db.from("orgs").select("doc_mode").eq("id", orgId).single();
    expect(data?.doc_mode).toBe("drive");

    const { data: denied } = await member.db.from("orgs").update({ doc_mode: "simon_says" }).eq("id", orgId).select("id");
    expect(denied ?? []).toHaveLength(0);
    const { data: outside } = await outsider.db.from("orgs").update({ doc_mode: "simon_says" }).eq("id", orgId).select("id");
    expect(outside ?? []).toHaveLength(0);

    const { error: bad } = await admin.db.from("orgs").update({ doc_mode: "onedrive" }).eq("id", orgId);
    expect(bad?.code).toBe("23514");

    const { data: ok, error } = await admin.db.from("orgs").update({ doc_mode: "simon_says" }).eq("id", orgId).select("doc_mode");
    expect(error).toBeNull();
    expect(ok?.[0]?.doc_mode).toBe("simon_says");
  });

  it("uploads: an admin writes, reads and deletes their own org's files; members and outsiders never", async () => {
    const path = `${orgId}/${randomUUID()}.pdf`;
    expect((await member.db.storage.from(BUCKET).upload(path, pdf(), { contentType: "application/pdf" })).error).not.toBeNull();
    expect((await outsider.db.storage.from(BUCKET).upload(path, pdf(), { contentType: "application/pdf" })).error).not.toBeNull();

    expect((await admin.db.storage.from(BUCKET).upload(path, pdf(), { contentType: "application/pdf" })).error).toBeNull();
    expect((await admin.db.storage.from(BUCKET).download(path)).error).toBeNull();
    // Members of the same förening never see the raw minutes; nobody outside does.
    expect((await member.db.storage.from(BUCKET).download(path)).error).not.toBeNull();
    expect((await outsider.db.storage.from(BUCKET).download(path)).error).not.toBeNull();
    const { data: listed } = await member.db.storage.from(BUCKET).list(orgId);
    expect(listed ?? []).toHaveLength(0);
    // No public URL works: the bucket is private.
    const { data: pub } = admin.db.storage.from(BUCKET).getPublicUrl(path);
    expect((await fetch(pub.publicUrl)).ok).toBe(false);

    await member.db.storage.from(BUCKET).remove([path]);
    expect((await admin.db.storage.from(BUCKET).download(path)).error).toBeNull();
    await admin.db.storage.from(BUCKET).remove([path]);
    expect((await admin.db.storage.from(BUCKET).download(path)).error).not.toBeNull();
  });

  it("uploads: only `<org>/<uuid>.(pdf|docx|txt)`, only the allowed types, at most 10 MB, never another org's folder", async () => {
    const id = randomUUID();
    for (const bad of [`${orgId}/protokoll.pdf`, `${orgId}/${id}.exe`, `${orgId}/${id}.pdf/x`, `${id}.pdf`, `${otherOrg}/${id}.pdf`]) {
      expect((await admin.db.storage.from(BUCKET).upload(bad, pdf(), { contentType: "application/pdf" })).error, bad).not.toBeNull();
    }
    const png = new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" });
    expect((await admin.db.storage.from(BUCKET).upload(`${orgId}/${randomUUID()}.pdf`, png, { contentType: "image/png" })).error).not.toBeNull();
    const big = new Blob([new Uint8Array(10 * 1024 * 1024 + 1)], { type: "application/pdf" });
    expect((await admin.db.storage.from(BUCKET).upload(`${orgId}/${randomUUID()}.pdf`, big, { contentType: "application/pdf" })).error).not.toBeNull();
  });

  it("a signed upload URL is made only for an admin of the org", async () => {
    const path = `${orgId}/${randomUUID()}.txt`;
    expect((await member.db.storage.from(BUCKET).createSignedUploadUrl(path)).error).not.toBeNull();
    const { data, error } = await admin.db.storage.from(BUCKET).createSignedUploadUrl(path);
    expect(error).toBeNull();
    const up = await admin.db.storage.from(BUCKET).uploadToSignedUrl(path, data!.token, new Blob(["Protokoll 2025-09-04"], { type: "text/plain" }), { contentType: "text/plain" });
    expect(up.error).toBeNull();
    await admin.db.storage.from(BUCKET).remove([path]);
  });

  it("uploads are rate-limited per org and hour; only an admin may claim", async () => {
    const { error } = await member.db.rpc("claim_protocol_upload", { p_org_id: orgId, p_kind: "start" });
    expect(error?.code).toBe("42501");
    const { error: bad } = await admin.db.rpc("claim_protocol_upload", { p_org_id: orgId, p_kind: "other" });
    expect(bad?.code).toBe("22023");
    const results: boolean[] = [];
    for (let i = 0; i < 31; i++) results.push((await admin.db.rpc("claim_protocol_upload", { p_org_id: orgId, p_kind: "start" })).data as boolean);
    expect(results.slice(0, 30).every(Boolean)).toBe(true);
    expect(results[30]).toBe(false);
    // Parsing has its own budget.
    expect((await admin.db.rpc("claim_protocol_upload", { p_org_id: orgId, p_kind: "parse" })).data).toBe(true);
    const { data: rows } = await admin.db.from("protocol_upload_claims").select("id").eq("org_id", orgId);
    expect(rows ?? []).toHaveLength(0);
  });

  it("imported old minutes: every member reads them while the tree is off; with it on, admins only", async () => {
    const { data: protocolId, error } = await admin.db.rpc("save_history_protocol", {
      p_org_id: orgId,
      p_drive_file_id: `upload_${"a".repeat(40)}`,
      p_section: 0,
      p_sections: 1,
      p_meeting_date: "2025-09-02",
      p_date_from: "doc",
      p_items: [{ kind: "decision", text: "Hackathonet planeras till februari" }],
    });
    expect(error).toBeNull();
    const read = async (u: TestUser) => ({
      protocols: ((await u.db.from("history_protocols").select("id").eq("id", protocolId as string)).data ?? []).length,
      items: ((await u.db.from("history_items").select("text").eq("protocol_id", protocolId as string)).data ?? []).length,
    });
    // Tree off (the default): members and admins read; outsiders never.
    expect(await read(member)).toEqual({ protocols: 1, items: 1 });
    expect(await read(admin)).toEqual({ protocols: 1, items: 1 });
    expect(await read(outsider)).toEqual({ protocols: 0, items: 0 });
    // Tree on: admins only.
    await adminClient().from("orgs").update({ groups_enabled: true }).eq("id", orgId);
    expect(await read(member)).toEqual({ protocols: 0, items: 0 });
    expect(await read(admin)).toEqual({ protocols: 1, items: 1 });
    await adminClient().from("orgs").update({ groups_enabled: false }).eq("id", orgId);
    expect(await read(member)).toEqual({ protocols: 1, items: 1 });
  });

  it("the stale-upload sweep is the service role's only", async () => {
    const { error } = await admin.db.rpc("stale_protocol_uploads");
    expect(error).not.toBeNull();
    const { error: ok } = await adminClient().rpc("stale_protocol_uploads");
    expect(ok).toBeNull();
  });

  it("a meeting without a Doc: the page (and so the download) has no Doc link, and outsiders get nothing", async () => {
    const { data: meeting, error } = await adminClient()
      .from("meetings")
      .insert({ org_id: orgId, started_by: admin.id, doc_id: null, notes_tab_id: null, status: "done", started_at: "2026-11-25T17:05:00Z", ended_at: "2026-11-25T18:00:00Z" })
      .select("id")
      .single();
    expect(error).toBeNull();
    const meetingId = meeting!.id as string;
    await adminClient().from("note_items").insert({ meeting_id: meetingId, id: "n1", section: "decision", text: "Vi köper nya flaggor" });
    const page = await loadOrgMeeting(member.db, member.id, orgId, meetingId);
    expect(page?.docUrl).toBeNull();
    expect(page?.decisions).toEqual(["Vi köper nya flaggor"]);
    expect(await loadOrgMeeting(outsider.db, outsider.id, orgId, meetingId)).toBeNull();
  });
});
