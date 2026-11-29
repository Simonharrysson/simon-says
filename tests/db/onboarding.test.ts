import { beforeAll, describe, expect, it } from "vitest";
import { adminClient, createTestUser, hasLocalSupabase, type TestUser } from "@/test/local-supabase";
import { createOrg, joinOrg } from "@/lib/db/orgs";
import { ARSMOTE, STYRELSEPROTOKOLL } from "@/lib/formats/standard";

// Onboarding (todo #5, migration 0035): the onboarding row, the board list's e-mail link to a
// member account, voice consent, per-type formats and the org-logos bucket. Fictional data.

async function inviteCode(orgId: string): Promise<string> {
  const { data } = await adminClient().from("orgs").select("invite_code").eq("id", orgId).single();
  return data!.invite_code as string;
}

async function newOrg(admin: TestUser, name: string): Promise<string> {
  const r = await createOrg(admin.db, name);
  if (!r.ok) throw new Error("org");
  return r.id;
}

async function person(orgId: string, name: string): Promise<string> {
  const { data, error } = await adminClient().from("people").insert({ org_id: orgId, name }).select("id").single();
  if (error) throw new Error(error.message);
  return data.id as string;
}

async function personRow(id: string) {
  const { data } = await adminClient().from("people").select("email, member_user_id, voice_consent_at, voice_consent_by").eq("id", id).single();
  return data!;
}

const png = () => new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0])], { type: "image/png" });

describe.skipIf(!hasLocalSupabase)("onboarding (0035)", () => {
  let admin: TestUser;
  let member: TestUser;
  let outsider: TestUser;
  let orgId: string;

  beforeAll(async () => {
    [admin, member, outsider] = await Promise.all([createTestUser("ob-adm"), createTestUser("ob-mem"), createTestUser("ob-out")]);
    orgId = await newOrg(admin, "Kom igång-föreningen");
    expect(await joinOrg(member.db, await inviteCode(orgId))).toBe(orgId);
  });

  it("a new förening gets an onboarding row; members read it, only admins change it", async () => {
    const { data } = await member.db.from("org_onboarding").select("done, skipped, completed_at").eq("org_id", orgId).single();
    expect(data).toMatchObject({ done: [], skipped: [], completed_at: null });

    const { data: denied } = await member.db.from("org_onboarding").update({ done: ["namn"] }).eq("org_id", orgId).select("org_id");
    expect(denied ?? []).toHaveLength(0);

    const { data: ok, error } = await admin.db.from("org_onboarding").update({ done: ["namn"], skipped: ["mapp"] }).eq("org_id", orgId).select("done");
    expect(error).toBeNull();
    expect(ok?.[0]?.done).toEqual(["namn"]);

    const { error: bad } = await admin.db.from("org_onboarding").update({ done: ["okand"] }).eq("org_id", orgId);
    expect(bad?.code).toBe("23514");

    const { data: hidden } = await outsider.db.from("org_onboarding").select("org_id").eq("org_id", orgId);
    expect(hidden ?? []).toHaveLength(0);
  });

  it("0073: the shared guide's steps and the preset; admins only, unknown values refused", async () => {
    const { data: ok, error } = await admin.db
      .from("org_onboarding")
      .update({ done: ["typ", "namn", "personer", "kalender"], skipped: ["ai"], preset: "annat" })
      .eq("org_id", orgId)
      .select("done, preset");
    expect(error).toBeNull();
    expect(ok?.[0]).toMatchObject({ done: ["typ", "namn", "personer", "kalender"], preset: "annat" });

    const { error: badPreset } = await admin.db.from("org_onboarding").update({ preset: "kund" }).eq("org_id", orgId);
    expect(badPreset?.code).toBe("23514");

    const { data: denied } = await member.db.from("org_onboarding").update({ preset: "foretag" }).eq("org_id", orgId).select("org_id");
    expect(denied ?? []).toHaveLength(0);

    // The preset never touches the org itself.
    const { data: org } = await admin.db.from("orgs").select("kind").eq("id", orgId).single();
    expect(org?.kind).toBe("forening");
    await admin.db.from("org_onboarding").update({ done: [], skipped: [], preset: null }).eq("org_id", orgId);
  });

  it("an e-mail on a board person links them to the member with that address", async () => {
    const p = await person(orgId, "Erik Lund");
    expect((await member.db.rpc("set_person_email", { p_person_id: p, p_email: member.email })).data).toBe("forbidden");
    expect((await admin.db.rpc("set_person_email", { p_person_id: p, p_email: "inte-en-adress" })).data).toBe("invalid");
    expect((await admin.db.rpc("set_person_email", { p_person_id: p, p_email: ` ${member.email.toUpperCase()} ` })).data).toBe("ok");
    expect(await personRow(p)).toMatchObject({ email: member.email.toLowerCase(), member_user_id: member.id });

    const q = await person(orgId, "Sara Nyström");
    expect((await admin.db.rpc("set_person_email", { p_person_id: q, p_email: member.email })).data).toBe("taken");
    // Clearing the e-mail keeps the link (the account is still that person's).
    expect((await admin.db.rpc("set_person_email", { p_person_id: p, p_email: "" })).data).toBe("ok");
    expect(await personRow(p)).toMatchObject({ email: null, member_user_id: member.id });
  });

  it("someone invited by e-mail is linked when they join", async () => {
    const newcomer = await createTestUser("ob-new");
    const p = await person(orgId, "Johan Ek");
    expect((await admin.db.rpc("set_person_email", { p_person_id: p, p_email: newcomer.email })).data).toBe("ok");
    expect((await personRow(p)).member_user_id).toBeNull();
    expect(await joinOrg(newcomer.db, await inviteCode(orgId))).toBe(orgId);
    expect((await personRow(p)).member_user_id).toBe(newcomer.id);
  });

  it("voice consent: an admin or the person's own account records it, others cannot", async () => {
    const p = await person(orgId, "Anna Berg");
    expect((await member.db.rpc("set_voice_consent", { p_person_id: p, p_consent: true })).data).toBe(false);
    expect((await outsider.db.rpc("set_voice_consent", { p_person_id: p, p_consent: true })).data).toBe(false);
    expect((await admin.db.rpc("set_voice_consent", { p_person_id: p, p_consent: true })).data).toBe(true);
    const row = await personRow(p);
    expect(row.voice_consent_at).not.toBeNull();
    expect(row.voice_consent_by).toBe(admin.id);
    expect((await admin.db.rpc("set_voice_consent", { p_person_id: p, p_consent: false })).data).toBe(true);
    expect(await personRow(p)).toMatchObject({ voice_consent_at: null, voice_consent_by: null });

    // A member may answer for the person linked to their own account.
    await adminClient().from("people").update({ member_user_id: member.id }).eq("id", p);
    await adminClient().from("people").update({ member_user_id: null }).neq("id", p).eq("org_id", orgId).eq("member_user_id", member.id);
    expect((await member.db.rpc("set_voice_consent", { p_person_id: p, p_consent: true })).data).toBe(true);
  });

  it("set_type_format stores a non-default version and points the förening at it (admins only)", async () => {
    const ars = { ...ARSMOTE, fixedAgendaItems: ARSMOTE.fixedAgendaItems.slice(0, 4) };
    const { error: denied } = await member.db.rpc("set_type_format", { p_org_id: orgId, p_type: "arsmote", p_profile: ars });
    expect(denied?.code).toBe("42501");
    const { error: mismatch } = await admin.db.rpc("set_type_format", { p_org_id: orgId, p_type: "arsmote", p_profile: STYRELSEPROTOKOLL });
    expect(mismatch?.code).toBe("22023");

    const { data: arsId, error } = await admin.db.rpc("set_type_format", { p_org_id: orgId, p_type: "arsmote", p_profile: ars });
    expect(error).toBeNull();
    const { data: styrId } = await admin.db.rpc("set_type_format", {
      p_org_id: orgId,
      p_type: "styrelsemote",
      p_profile: { ...STYRELSEPROTOKOLL, requiredItems: ["Fråga om beslutsmässighet"] },
    });
    const { data: org } = await adminClient().from("orgs").select("arsmote_format_id, styrelse_format_id").eq("id", orgId).single();
    expect(org).toEqual({ arsmote_format_id: arsId, styrelse_format_id: styrId });
    const { data: rows } = await adminClient().from("format_profiles").select("is_default, approved_by").in("id", [arsId, styrId]);
    expect(rows?.every((r) => r.is_default === false && r.approved_by === admin.id)).toBe(true);
  });

  it("org-logos: admins write their förening's logo, members read it, nobody else", async () => {
    const path = `${orgId}/logo`;
    const up = await member.db.storage.from("org-logos").upload(path, png(), { contentType: "image/png", upsert: true });
    expect(up.error).not.toBeNull();

    const ok = await admin.db.storage.from("org-logos").upload(path, png(), { contentType: "image/png", upsert: true });
    expect(ok.error).toBeNull();
    const again = await admin.db.storage.from("org-logos").upload(path, png(), { contentType: "image/png", upsert: true });
    expect(again.error).toBeNull();

    const bad = await admin.db.storage.from("org-logos").upload(`${orgId}/annat.png`, png(), { contentType: "image/png" });
    expect(bad.error).not.toBeNull();
    const svg = await admin.db.storage
      .from("org-logos")
      .upload(path, new Blob(["<svg/>"], { type: "image/svg+xml" }), { contentType: "image/svg+xml", upsert: true });
    expect(svg.error).not.toBeNull();

    const read = await member.db.storage.from("org-logos").download(path);
    expect(read.error).toBeNull();
    const outside = await outsider.db.storage.from("org-logos").download(path);
    expect(outside.error).not.toBeNull();

    const other = await newOrg(outsider, "Annan förening");
    const cross = await admin.db.storage.from("org-logos").upload(`${other}/logo`, png(), { contentType: "image/png", upsert: true });
    expect(cross.error).not.toBeNull();

    const { error: rm } = await admin.db.storage.from("org-logos").remove([path]);
    expect(rm).toBeNull();
  });

  it("org-icon-originals (0076): admins only, read and write; only <org>/original", async () => {
    const path = `${orgId}/original`;
    expect((await member.db.storage.from("org-icon-originals").upload(path, png(), { contentType: "image/png", upsert: true })).error).not.toBeNull();
    expect((await admin.db.storage.from("org-icon-originals").upload(path, png(), { contentType: "image/png", upsert: true })).error).toBeNull();
    expect((await admin.db.storage.from("org-icon-originals").upload(`${orgId}/logo`, png(), { contentType: "image/png", upsert: true })).error).not.toBeNull();
    const svg = await admin.db.storage.from("org-icon-originals").upload(path, new Blob(["<svg/>"], { type: "image/svg+xml" }), { contentType: "image/svg+xml", upsert: true });
    expect(svg.error).not.toBeNull();
    expect((await admin.db.storage.from("org-icon-originals").download(path)).error).toBeNull();
    expect((await member.db.storage.from("org-icon-originals").download(path)).error).not.toBeNull();
    expect((await outsider.db.storage.from("org-icon-originals").download(path)).error).not.toBeNull();
    const other = await newOrg(outsider, "Tredje föreningen");
    expect((await admin.db.storage.from("org-icon-originals").upload(`${other}/original`, png(), { contentType: "image/png", upsert: true })).error).not.toBeNull();
    // The columns: admins write them (the route runs as the admin), the checks hold.
    expect((await admin.db.from("orgs").update({ icon_bg: "#ABCDEF" }).eq("id", orgId)).error).not.toBeNull();
    expect((await admin.db.from("orgs").update({ icon_bg: "#abcdef", icon_crop: { cx: 0.5, cy: 0.5, zoom: 1 } }).eq("id", orgId)).error).toBeNull();
    const { data: asMember } = await member.db.from("orgs").update({ icon_bg: "#000000" }).eq("id", orgId).select("id");
    expect(asMember ?? []).toEqual([]);
    expect((await admin.db.storage.from("org-icon-originals").remove([path])).error).toBeNull();
  });
});

describe.skipIf(!hasLocalSupabase)("onboarding (0035): review fixes", () => {
  let admin: TestUser;
  let member: TestUser;
  let orgId: string;

  beforeAll(async () => {
    [admin, member] = await Promise.all([createTestUser("obf-adm"), createTestUser("obf-mem")]);
    orgId = await newOrg(admin, "Granskningsföreningen");
    expect(await joinOrg(member.db, await inviteCode(orgId))).toBe(orgId);
  });

  it("an unconfirmed address never links, on join or by set_person_email", async () => {
    const email = `obf-unconf-${Date.now()}@test.local`;
    const { data, error } = await adminClient().auth.admin.createUser({ email, password: `pw-${Date.now()}x`, email_confirm: false });
    if (error || !data.user) throw new Error(error?.message);
    const p = await person(orgId, "Obekräftad Olsson");
    expect((await admin.db.rpc("set_person_email", { p_person_id: p, p_email: email })).data).toBe("ok");
    // Joins (written as the server would; the trigger runs either way).
    const { error: joinError } = await adminClient().from("org_members").insert({ org_id: orgId, user_id: data.user.id });
    expect(joinError).toBeNull();
    expect((await personRow(p)).member_user_id).toBeNull();
    expect((await admin.db.rpc("set_person_email", { p_person_id: p, p_email: ` ${email.toUpperCase()} ` })).data).toBe("ok");
    expect((await personRow(p)).member_user_id).toBeNull();
  });

  it("add_board_person: one transaction; a duplicate name points at the existing row; bad e-mail adds nothing", async () => {
    const add = (name: string, email: string, role = "") =>
      admin.db.rpc("add_board_person", { p_org_id: orgId, p_name: name, p_role: role, p_email: email, p_member_user_id: null });
    const { data: ok } = await add("Lisa Holm", "lisa@example.com", "Kassör");
    expect(ok.result).toBe("ok");
    const { data: row } = await adminClient().from("people").select("name, role, email").eq("id", ok.id).single();
    expect(row).toEqual({ name: "Lisa Holm", role: "Kassör", email: "lisa@example.com" });

    expect((await add(" lisa holm ", "")).data).toEqual({ result: "duplicate", id: ok.id });
    expect((await add("Per Ström", "lisa@example.com")).data).toEqual({ result: "taken" });
    expect((await add("Per Ström", "inte-en-adress")).data).toEqual({ result: "invalid" });
    const { count } = await adminClient().from("people").select("*", { count: "exact", head: true }).eq("org_id", orgId).eq("name", "Per Ström");
    expect(count).toBe(0);
    expect((await member.db.rpc("add_board_person", { p_org_id: orgId, p_name: "X", p_role: "", p_email: "", p_member_user_id: null })).data).toEqual({ result: "forbidden" });

    // Naming a member links straight away.
    const { data: named } = await admin.db.rpc("add_board_person", { p_org_id: orgId, p_name: "Medlem Månsson", p_role: "", p_email: "", p_member_user_id: member.id });
    expect(named.result).toBe("ok");
    expect((await personRow(named.id)).member_user_id).toBe(member.id);
  });

  it("a new e-mail on a linked person unlinks the old account; leaving clears voice consent", async () => {
    const { data: p } = await adminClient().from("people").select("id").eq("org_id", orgId).eq("member_user_id", member.id).single();
    const id = p!.id as string;
    expect((await admin.db.rpc("set_voice_consent", { p_person_id: id, p_consent: true })).data).toBe(true);
    expect((await admin.db.rpc("set_person_email", { p_person_id: id, p_email: "ny-adress@example.com" })).data).toBe("ok");
    expect(await personRow(id)).toMatchObject({ email: "ny-adress@example.com", member_user_id: null, voice_consent_at: null });

    // Back to the member's own address: linked again; then the member leaves → consent cleared.
    expect((await admin.db.rpc("set_person_email", { p_person_id: id, p_email: member.email })).data).toBe("ok");
    expect((await personRow(id)).member_user_id).toBe(member.id);
    expect((await admin.db.rpc("set_voice_consent", { p_person_id: id, p_consent: true })).data).toBe(true);
    expect((await member.db.rpc("leave_org", { p_org_id: orgId })).error).toBeNull();
    expect(await personRow(id)).toMatchObject({ member_user_id: null, voice_consent_at: null, voice_consent_by: null });
  });

  it("set_type_formats saves both in one call; the same lists again reuse the rows", async () => {
    const ars = { ...ARSMOTE, fixedAgendaItems: ARSMOTE.fixedAgendaItems.slice(0, 3) };
    const styr = { ...STYRELSEPROTOKOLL, requiredItems: ["Fråga om beslutsmässighet"] };
    expect((await admin.db.rpc("set_type_formats", { p_org_id: orgId, p_styrelse: styr, p_arsmote: ars })).error).toBeNull();
    const before = await adminClient().from("format_profiles").select("id").eq("org_id", orgId);
    expect((await admin.db.rpc("set_type_formats", { p_org_id: orgId, p_styrelse: styr, p_arsmote: ars })).error).toBeNull();
    const after = await adminClient().from("format_profiles").select("id").eq("org_id", orgId);
    expect(after.data?.length).toBe(before.data?.length);
    // A wrong kind rolls the whole call back.
    const { error } = await admin.db.rpc("set_type_formats", { p_org_id: orgId, p_styrelse: { ...styr, requiredItems: ["Annat"] }, p_arsmote: STYRELSEPROTOKOLL });
    expect(error?.code).toBe("22023");
    const { data: org } = await adminClient().from("orgs").select("styrelse_format_id").eq("id", orgId).single();
    const { data: still } = await adminClient().from("format_profiles").select("profile").eq("id", org!.styrelse_format_id).single();
    expect((still!.profile as { requiredItems: string[] }).requiredItems).toEqual(["Fråga om beslutsmässighet"]);
  });
});
