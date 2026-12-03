import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { adminClient, createTestUser, hasLocalSupabase, type TestUser } from "@/test/local-supabase";
import { createOrg, joinOrg } from "@/lib/db/orgs";
import { VECKOMOTE } from "@/lib/formats/standard";

// Templates by upload (0093): format_templates (members read, admins change through the
// functions), the private `format-templates` bucket (admins of the org only, names checked).
// Fictional data.

const BUCKET = "format-templates";
const PROFILE = { ...VECKOMOTE, kind: "learned", title: "Protokoll bokcirkeln" };
const md = () => new Blob([new TextEncoder().encode("# Protokoll bokcirkeln\n1. Mötets öppnande\n")], { type: "text/markdown" });

async function inviteCode(orgId: string): Promise<string> {
  const { data } = await adminClient().from("orgs").select("invite_code").eq("id", orgId).single();
  return data!.invite_code as string;
}

describe.skipIf(!hasLocalSupabase)("templates by upload (0093)", () => {
  let admin: TestUser;
  let member: TestUser;
  let outsider: TestUser;
  let orgId: string;
  let otherOrg: string;

  /** A template file under a fresh id, written as the server does (service role); returns the id. */
  async function uploadFile(_u: TestUser, org = orgId, kind = "md"): Promise<string> {
    const id = randomUUID();
    const { error } = await adminClient().storage.from(BUCKET).upload(`${org}/${id}.${kind}`, md(), { contentType: "text/markdown" });
    if (error) throw new Error(`upload: ${error.message}`);
    return id;
  }

  async function addTemplate(u: TestUser, name: string, org = orgId): Promise<{ id: string; profileId: string }> {
    const id = await uploadFile(u, org);
    const { data, error } = await u.db.rpc("add_format_template", { p_org_id: org, p_template_id: id, p_profile: PROFILE, p_name: name, p_file_kind: "md", p_file_size: 40 });
    if (error) throw new Error(`add: ${error.code} ${error.message}`);
    return { id, profileId: data as string };
  }

  beforeAll(async () => {
    [admin, member, outsider] = await Promise.all([createTestUser("tp-adm"), createTestUser("tp-mem"), createTestUser("tp-out")]);
    const r = await createOrg(admin.db, "Bokcirkeln Ekdala");
    if (!r.ok) throw new Error("org");
    orgId = r.id;
    expect(await joinOrg(member.db, await inviteCode(orgId))).toBe(orgId);
    const o = await createOrg(outsider.db, "Padelklubben Norr");
    if (!o.ok) throw new Error("org");
    otherOrg = o.id;
  });

  it("files: only the server writes or deletes; an admin reads their org's; members and outsiders never; no public URL", async () => {
    const path = `${orgId}/${randomUUID()}.md`;
    for (const u of [member, outsider, admin]) {
      expect((await u.db.storage.from(BUCKET).upload(path, md(), { contentType: "text/markdown" })).error).not.toBeNull();
      expect((await u.db.storage.from(BUCKET).createSignedUploadUrl(path)).error).not.toBeNull();
    }
    expect((await adminClient().storage.from(BUCKET).upload(path, md(), { contentType: "text/markdown" })).error).toBeNull();
    expect((await admin.db.storage.from(BUCKET).download(path)).error).toBeNull();
    expect((await member.db.storage.from(BUCKET).download(path)).error).not.toBeNull();
    expect((await outsider.db.storage.from(BUCKET).download(path)).error).not.toBeNull();
    expect((await member.db.storage.from(BUCKET).list(orgId)).data ?? []).toHaveLength(0);
    // Signed URLs only for an admin; the bucket is private.
    expect((await member.db.storage.from(BUCKET).createSignedUrl(path, 60)).error).not.toBeNull();
    expect((await admin.db.storage.from(BUCKET).createSignedUrl(path, 60)).error).toBeNull();
    const { data: pub } = admin.db.storage.from(BUCKET).getPublicUrl(path);
    expect((await fetch(pub.publicUrl)).ok).toBe(false);
    // Nobody signed in can remove it, not even an admin (the server does, after its check).
    for (const u of [member, admin]) await u.db.storage.from(BUCKET).remove([path]);
    expect((await admin.db.storage.from(BUCKET).download(path)).error).toBeNull();
    await adminClient().storage.from(BUCKET).remove([path]);
  });

  it("files: only `<org>/<uuid>.(pdf|docx|txt|md)` is readable as an org's, at most 5 MB, the allowed types only", async () => {
    const id = randomUUID();
    // Bad names are never an org's: even written by the server, no admin can read them.
    for (const bad of [`${orgId}/mall.md`, `${orgId}/${id}.exe`, `${orgId}/${id}.md/x`]) {
      await adminClient().storage.from(BUCKET).upload(bad, md(), { contentType: "text/markdown", upsert: true });
      expect((await admin.db.storage.from(BUCKET).download(bad)).error, bad).not.toBeNull();
      await adminClient().storage.from(BUCKET).remove([bad]);
    }
    const html = new Blob(["<script></script>"], { type: "text/html" });
    expect((await adminClient().storage.from(BUCKET).upload(`${orgId}/${randomUUID()}.md`, html, { contentType: "text/html" })).error).not.toBeNull();
    const big = new Blob([new Uint8Array(5 * 1024 * 1024 + 1)], { type: "text/plain" });
    expect((await adminClient().storage.from(BUCKET).upload(`${orgId}/${randomUUID()}.txt`, big, { contentType: "text/plain" })).error).not.toBeNull();
  });

  it("add: admins only, only for a file that is there, only a learned format; names are free and never a built-in's", async () => {
    const id = await uploadFile(admin);
    const args = { p_org_id: orgId, p_template_id: id, p_profile: PROFILE, p_name: "Bokcirkeln", p_file_kind: "md", p_file_size: 40 };
    expect((await member.db.rpc("add_format_template", args)).error?.code).toBe("42501");
    expect((await outsider.db.rpc("add_format_template", args)).error?.code).toBe("42501");
    expect((await admin.db.rpc("add_format_template", { ...args, p_template_id: randomUUID() })).error?.code).toBe("P0002");
    expect((await admin.db.rpc("add_format_template", { ...args, p_file_kind: "docx" })).error?.code).toBe("P0002");
    expect((await admin.db.rpc("add_format_template", { ...args, p_file_kind: "exe" })).error?.code).toBe("22023");
    expect((await admin.db.rpc("add_format_template", { ...args, p_profile: VECKOMOTE })).error?.code).toBe("22023");
    // Another org's file can't be claimed by this org's id either.
    const theirs = await uploadFile(outsider, otherOrg);
    expect((await admin.db.rpc("add_format_template", { ...args, p_template_id: theirs })).error?.code).toBe("P0002");

    const { data: profileId, error } = await admin.db.rpc("add_format_template", args);
    expect(error).toBeNull();
    const { data: profile } = await adminClient().from("format_profiles").select("org_id, kind, is_default").eq("id", profileId as string).single();
    expect(profile).toEqual({ org_id: orgId, kind: "learned", is_default: false });

    const second = await addTemplate(admin, "bokcirkeln ");
    const builtIn = await addTemplate(admin, "Tom");
    const blank = await addTemplate(admin, "   ");
    const { data: names } = await member.db.from("format_templates").select("id, name").in("id", [id, second.id, builtIn.id, blank.id]);
    const byId = Object.fromEntries((names ?? []).map((n) => [n.id, n.name]));
    expect([byId[id], byId[second.id], byId[builtIn.id], byId[blank.id]]).toEqual(["Bokcirkeln", "bokcirkeln 2", "Tom 2", "Mall"]);
    // A long name cut at a space never ends in one (so it can't collide with its trimmed twin).
    const cutAt = await addTemplate(admin, `${"a".repeat(55)} bcdef`);
    const { data: cutName } = await member.db.from("format_templates").select("name").eq("id", cutAt.id).single();
    expect(cutName?.name).toBe("a".repeat(55));
  });

  it("read: every member of the org reads the list and its format; outsiders nothing; nobody writes directly", async () => {
    const tpl = await addTemplate(admin, "Läsbar");
    expect(((await member.db.from("format_templates").select("id").eq("id", tpl.id)).data ?? []).length).toBe(1);
    expect(((await member.db.from("format_profiles").select("id").eq("id", tpl.profileId)).data ?? []).length).toBe(1);
    expect(((await outsider.db.from("format_templates").select("id").eq("id", tpl.id)).data ?? []).length).toBe(0);

    for (const u of [admin, member]) {
      expect((await u.db.from("format_templates").update({ name: "Kapad" }).eq("id", tpl.id)).error).not.toBeNull();
      expect((await u.db.from("format_templates").delete().eq("id", tpl.id)).error).not.toBeNull();
      const ins = await u.db.from("format_templates").insert({ org_id: orgId, format_profile_id: tpl.profileId, name: "Direkt" });
      expect(ins.error).not.toBeNull();
    }
    const { data } = await adminClient().from("format_templates").select("name, deleted_at").eq("id", tpl.id).single();
    expect(data).toEqual({ name: "Läsbar", deleted_at: null });
  });

  it("a template's format must be its own org's (composite key)", async () => {
    const { data: theirs } = await adminClient().from("format_profiles").insert({ org_id: otherOrg, kind: "learned", profile: PROFILE }).select("id").single();
    const { error } = await adminClient().from("format_templates").insert({ org_id: orgId, format_profile_id: theirs!.id, name: "Lånad" });
    expect(error?.code).toBe("23503");
  });

  it("rename: admins only; unique per org (case-insensitive); never blank, too long or a built-in's name", async () => {
    const a = await addTemplate(admin, "Höstmöte");
    const b = await addTemplate(admin, "Vårmöte");
    expect((await member.db.rpc("rename_format_template", { p_org_id: orgId, p_template_id: a.id, p_name: "X" })).error?.code).toBe("42501");
    expect((await outsider.db.rpc("rename_format_template", { p_org_id: orgId, p_template_id: a.id, p_name: "X" })).error?.code).toBe("42501");
    expect((await admin.db.rpc("rename_format_template", { p_org_id: orgId, p_template_id: a.id, p_name: " vårmöte " })).error?.code).toBe("23505");
    for (const bad of ["Standard", "TOM", "Blank", "   ", "x".repeat(61)]) {
      expect((await admin.db.rpc("rename_format_template", { p_org_id: orgId, p_template_id: a.id, p_name: bad })).error?.code, bad).toBe("23514");
    }
    // The id must be this org's.
    expect((await admin.db.rpc("rename_format_template", { p_org_id: orgId, p_template_id: randomUUID(), p_name: "X" })).error?.code).toBe("P0002");
    expect((await admin.db.rpc("rename_format_template", { p_org_id: orgId, p_template_id: a.id, p_name: "  Höstmöte   2026 " })).error).toBeNull();
    const { data } = await member.db.from("format_templates").select("name").eq("id", a.id).single();
    expect(data?.name).toBe("Höstmöte 2026");
    expect(b.id).toBeTruthy();
  });

  it("delete: admins only; soft (the format stays for past meetings), the file's name back, the default cleared, its name free again", async () => {
    const tpl = await addTemplate(admin, "Gammal mall");
    await adminClient().from("format_profiles").update({ is_default: false }).eq("org_id", orgId);
    await adminClient().from("format_profiles").update({ is_default: true }).eq("id", tpl.profileId);
    expect((await member.db.rpc("delete_format_template", { p_org_id: orgId, p_template_id: tpl.id })).error?.code).toBe("42501");
    const { data: key, error } = await admin.db.rpc("delete_format_template", { p_org_id: orgId, p_template_id: tpl.id });
    expect(error).toBeNull();
    expect(key).toBe(`${orgId}/${tpl.id}.md`);
    const { data: row } = await adminClient().from("format_templates").select("deleted_at, file_kind").eq("id", tpl.id).single();
    expect(row?.deleted_at).not.toBeNull();
    expect(row?.file_kind).toBeNull();
    const { data: profile } = await adminClient().from("format_profiles").select("id, is_default").eq("id", tpl.profileId).single();
    expect(profile).toEqual({ id: tpl.profileId, is_default: false });
    // Gone for good: no second delete, no rename; the name can be used again.
    expect((await admin.db.rpc("delete_format_template", { p_org_id: orgId, p_template_id: tpl.id })).error?.code).toBe("P0002");
    expect((await admin.db.rpc("rename_format_template", { p_org_id: orgId, p_template_id: tpl.id, p_name: "Ny" })).error?.code).toBe("P0002");
    const again = await addTemplate(admin, "Gammal mall");
    const { data: name } = await member.db.from("format_templates").select("name").eq("id", again.id).single();
    expect(name?.name).toBe("Gammal mall");
  });

  it("ensure (Mötesformat's learned format): admins only; the same format moves its template, a new one is added", async () => {
    const { data: first } = await adminClient().from("format_profiles").insert({ org_id: orgId, kind: "learned", profile: { ...PROFILE, title: "Ensure" } }).select("id").single();
    const { data: second } = await adminClient().from("format_profiles").insert({ org_id: orgId, kind: "learned", profile: { ...PROFILE, title: "Ensure" } }).select("id").single();
    expect((await member.db.rpc("ensure_format_template", { p_org_id: orgId, p_profile_id: first!.id })).error?.code).toBe("42501");
    const { data: t1 } = await admin.db.rpc("ensure_format_template", { p_org_id: orgId, p_profile_id: first!.id });
    const { data: t2 } = await admin.db.rpc("ensure_format_template", { p_org_id: orgId, p_profile_id: second!.id });
    expect(t2).toBe(t1);
    const { data: row } = await member.db.from("format_templates").select("format_profile_id").eq("id", t1 as string).single();
    expect(row?.format_profile_id).toBe(second!.id);
    // Another org's format, or a standard one: refused.
    const { data: theirs } = await adminClient().from("format_profiles").insert({ org_id: otherOrg, kind: "learned", profile: PROFILE }).select("id").single();
    expect((await admin.db.rpc("ensure_format_template", { p_org_id: orgId, p_profile_id: theirs!.id })).error?.code).toBe("42501");
  });

  it("learn claims: admins only, at most 20 an hour per org, never two at once past the limit", async () => {
    expect((await member.db.rpc("claim_template_learn", { p_org_id: orgId })).error?.code).toBe("42501");
    const results = await Promise.all(Array.from({ length: 25 }, () => admin.db.rpc("claim_template_learn", { p_org_id: orgId })));
    expect(results.filter((r) => r.data === true)).toHaveLength(20);
    expect(results.filter((r) => r.data === false)).toHaveLength(5);
    expect((await admin.db.from("template_learn_claims").select("id").eq("org_id", orgId)).data ?? []).toHaveLength(0);
  });

  it("at most 20 live templates per org", async () => {
    const { count } = await adminClient().from("format_templates").select("id", { count: "exact", head: true }).eq("org_id", orgId).is("deleted_at", null);
    for (let i = count ?? 0; i < 20; i++) await addTemplate(admin, `Fyllnad ${i}`);
    const id = await uploadFile(admin);
    const { error } = await admin.db.rpc("add_format_template", { p_org_id: orgId, p_template_id: id, p_profile: PROFILE, p_name: "En för mycket", p_file_kind: "md", p_file_size: 40 });
    expect(error?.code).toBe("P0001");
    // Mötesformat's learned format is capped the same way.
    const { data: extra } = await adminClient().from("format_profiles").insert({ org_id: orgId, kind: "learned", profile: { ...PROFILE, title: "Ny version" } }).select("id").single();
    expect((await admin.db.rpc("ensure_format_template", { p_org_id: orgId, p_profile_id: extra!.id })).error?.code).toBe("P0001");
  });

  it("the stale-file sweep and the name helper are the service role's only", async () => {
    expect((await admin.db.rpc("stale_template_files")).error).not.toBeNull();
    expect((await admin.db.rpc("free_template_name", { p_org_id: orgId, p_name: "x" })).error).not.toBeNull();
    expect((await adminClient().rpc("stale_template_files")).error).toBeNull();
  });
});
