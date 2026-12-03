import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminClient, createTestUser, hasLocalSupabase, type TestUser } from "@/test/local-supabase";
import { createOrg, joinOrg } from "@/lib/db/orgs";
import { VECKOMOTE } from "@/lib/formats/standard";
import type { DocStructure } from "@/lib/formats/structure";

// The template routes (0093) against the local stack as real signed-in users: RLS, storage's
// policies and the 0093 functions decide. Claude is mocked (no paid calls): it answers a fixed
// learned format and records the structure it was sent. Fictional files only.

const m = vi.hoisted(() => ({ db: null as SupabaseClient | null, proposeFormat: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => m.db }));
// The server's own client (storage writes and deletes): the local stack's service role.
vi.mock("@/lib/supabase/admin", async () => ({ supabaseAdmin: (await import("@/test/local-supabase")).adminClient }));
vi.mock("@/lib/formats/learn", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/formats/learn")>()),
  proposeFormat: m.proposeFormat,
}));

const route = await import("@/app/api/orgs/[id]/templates/route");
const one = await import("@/app/api/orgs/[id]/templates/[templateId]/route");

const BUCKET = "format-templates";
const LEARNED = { ...VECKOMOTE, kind: "learned" as const, title: "Protokoll bokcirkeln" };
const FILE = [
  "# Protokoll bokcirkeln 2025-03-04",
  "",
  "Protokoll fört vid ordinarie möte i Bokcirkeln Ekdala.",
  "",
  "Datum: 2025-03-04",
  "",
  "## Dagordning",
  "1. Mötets öppnande",
  "2. Månadens bok: Mio läste högt",
  "3. Övrigt",
  "",
  "Protokollet justeras vid nästa möte.",
  "Justerare: ________",
].join("\n");

/** learn → the proposal (nothing saved), then save it as the admin. */
async function learnAndSave(orgId: string, up: { templateId: string; kind: string }): Promise<{ id: string; profileId: string; name: string }> {
  const learned = await post(orgId, { action: "learn", ...up });
  expect(learned.status).toBe(200);
  const saved = await post(orgId, { action: "save", templateId: up.templateId });
  expect(saved.status).toBe(200);
  return ((await saved.json()) as { template: { id: string; profileId: string; name: string } }).template;
}

const json = (method: string, url: string, body?: unknown) =>
  new NextRequest(url, { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) });
const post = (orgId: string, body: unknown) => route.POST(json("POST", `https://x.test/api/orgs/${orgId}/templates`, body), { params: Promise.resolve({ id: orgId }) });
const onTemplate = (method: "GET" | "PATCH" | "DELETE", orgId: string, templateId: string, body?: unknown) =>
  one[method](json(method, `https://x.test/api/orgs/${orgId}/templates/${templateId}`, body), { params: Promise.resolve({ id: orgId, templateId }) });

describe.skipIf(!hasLocalSupabase)("template routes (0093)", () => {
  let admin: TestUser;
  let member: TestUser;
  let orgId: string;

  beforeAll(async () => {
    [admin, member] = await Promise.all([createTestUser("tpr-adm"), createTestUser("tpr-mem")]);
    const r = await createOrg(admin.db, "Bokcirkeln Ekdala");
    if (!r.ok) throw new Error("org");
    orgId = r.id;
    const { data } = await adminClient().from("orgs").select("invite_code").eq("id", orgId).single();
    expect(await joinOrg(member.db, data!.invite_code as string)).toBe(orgId);
    await adminClient().from("people").insert({ org_id: orgId, name: "Mio Lund" });
  });

  beforeEach(() => {
    m.proposeFormat.mockReset().mockResolvedValue({ ok: true, profile: LEARNED, explanation: "", qualityNote: "", usage: {} });
  });

  /** The browser's two steps: start, then the bytes to the signed URL. */
  async function startAndPut(name: string, bytes: Uint8Array | string): Promise<{ templateId: string; kind: string }> {
    m.db = admin.db;
    const res = await post(orgId, { action: "start", name, size: typeof bytes === "string" ? bytes.length : bytes.length });
    expect(res.status).toBe(200);
    const start = (await res.json()) as { templateId: string; kind: string; uploadUrl: string; contentType: string };
    expect(start.uploadUrl).toContain(`${orgId}/${start.templateId}.${start.kind}`);
    const put = await fetch(start.uploadUrl, { method: "PUT", headers: { "content-type": start.contentType, "x-upsert": "false" }, body: new Blob([bytes as BlobPart]) });
    expect(put.ok).toBe(true);
    return { templateId: start.templateId, kind: start.kind };
  }

  it("members and outsiders are refused every step", async () => {
    m.db = member.db;
    expect((await post(orgId, { action: "start", name: "mall.md", size: 10 })).status).toBe(403);
    expect((await post(orgId, { action: "learn", templateId: crypto.randomUUID(), kind: "md" })).status).toBe(403);
    expect((await onTemplate("PATCH", orgId, crypto.randomUUID(), { name: "X" })).status).toBe(403);
    expect((await onTemplate("DELETE", orgId, crypto.randomUUID())).status).toBe(403);
    expect((await onTemplate("GET", orgId, crypto.randomUUID())).status).toBe(403);
  });

  it("start: only the four kinds, at most 5 MB", async () => {
    m.db = admin.db;
    expect((await post(orgId, { action: "start", name: "mall.docm", size: 10 })).status).toBe(415);
    expect((await post(orgId, { action: "start", name: "mall.exe", size: 10 })).status).toBe(415);
    expect((await post(orgId, { action: "start", name: "mall.pdf", size: 5 * 1024 * 1024 + 1 })).status).toBe(413);
    expect((await post(orgId, { action: "start", name: "mall.pdf", size: -1 })).status).toBe(400);
  });

  it("learn: a path piece that is not an id never reaches storage", async () => {
    m.db = admin.db;
    for (const body of [
      { action: "learn", templateId: "../x", kind: "md" },
      { action: "learn", templateId: crypto.randomUUID(), kind: "md/../../x" },
      { action: "learn", templateId: crypto.randomUUID(), kind: "html" },
    ]) {
      expect((await post(orgId, body)).status).toBe(400);
    }
    expect(m.proposeFormat).not.toHaveBeenCalled();
  });

  it("upload → learn → review → save: the structure only goes to Claude, the fixed wording is kept, nothing is saved before the admin says so", async () => {
    const { templateId, kind } = await startAndPut("Protokoll mars.md", FILE);
    // Only the server writes to the bucket: the admin's signed URL came from it.
    const res = await post(orgId, { action: "learn", templateId, kind });
    expect(res.status).toBe(200);
    const { proposal } = (await res.json()) as { proposal: { name: string; profile?: unknown; blocks: { type: string; text?: string }[] } };
    expect(proposal.name).toBe("Protokoll bokcirkeln");
    // The format stays on the server, as a draft (the browser gets its name and page only).
    expect(proposal.profile).toBeUndefined();
    const { data: draft } = await adminClient().from("template_drafts").select("org_id, profile, file_kind, file_size").eq("id", templateId).single();
    expect(draft).toMatchObject({ org_id: orgId, file_kind: "md", file_size: new TextEncoder().encode(FILE).length });
    // The org's own wording, found without Claude, and the page it makes.
    expect(draft!.profile).toMatchObject({ intro: ["Protokoll fört vid ordinarie möte i Bokcirkeln Ekdala."], outro: ["Protokollet justeras vid nästa möte."], signatures: ["Justerare"] });
    const texts = proposal.blocks.map((b) => b.text ?? "");
    expect(texts).toEqual(expect.arrayContaining(["Protokoll bokcirkeln", "Protokoll fört vid ordinarie möte i Bokcirkeln Ekdala.", "Protokollet justeras vid nästa möte."]));
    // Not saved yet: members see nothing.
    expect((await member.db.from("format_templates").select("id").eq("id", templateId)).data ?? []).toHaveLength(0);

    // What Claude saw: standing labels and counts; no names, dates, topics or fixed wording.
    const sent = m.proposeFormat.mock.calls[0][0] as { docs: { structure: DocStructure }[]; note: string };
    expect(sent.docs[0].structure).toMatchObject({ title: "Protokoll bokcirkeln", tableLabels: ["Datum"], topItems: ["Mötets öppnande", "Övrigt"] });
    expect(JSON.stringify([sent.docs, sent.note])).not.toMatch(/Mio|2025|läste|Månadens|justeras|Ekdala/);
    expect(sent.note).toContain("ONE old protocol");

    // A profile or file facts from the browser are never used: only the draft's id and a name.
    const saved = await post(orgId, { action: "save", templateId, profile: { ...LEARNED, title: "Kapad", intro: ["Injicerad text"] }, size: 1, kind: "pdf" });
    expect(saved.status).toBe(200);
    const out = ((await saved.json()) as { template: { id: string; profileId: string; name: string } }).template;
    expect(out).toMatchObject({ id: templateId, name: "Protokoll bokcirkeln" });
    const { data: row } = await member.db.from("format_templates").select("name, file_kind, format_profile_id").eq("id", templateId).single();
    expect(row).toEqual({ name: "Protokoll bokcirkeln", file_kind: "md", format_profile_id: out.profileId });
    const { data: stored } = await adminClient().from("format_profiles").select("profile").eq("id", out.profileId).single();
    expect(JSON.stringify(stored!.profile)).not.toMatch(/Kapad|Injicerad/);
    expect((await adminClient().from("format_templates").select("file_size").eq("id", templateId).single()).data?.file_size).toBe(new TextEncoder().encode(FILE).length);
    expect((await admin.db.storage.from(BUCKET).download(`${orgId}/${templateId}.md`)).error).toBeNull();

    // A repeated learn, save or discard changes nothing and keeps the file.
    expect((await post(orgId, { action: "learn", templateId, kind })).status).toBe(409);
    expect((await post(orgId, { action: "discard", templateId, kind })).status).toBe(409);
    expect((await post(orgId, { action: "save", templateId })).status).toBe(404);
    expect((await admin.db.storage.from(BUCKET).download(`${orgId}/${templateId}.md`)).error).toBeNull();

    // The kept file: a 60-second signed URL for an admin only; an uppercase org id is the same org.
    m.db = admin.db;
    const file = await onTemplate("GET", orgId.toUpperCase(), templateId);
    expect(file.status).toBe(303);
    expect(file.headers.get("location")).toMatch(/\/object\/sign\/format-templates\//);
    expect(file.headers.get("cache-control")).toBe("no-store");
  });

  it("Avbryt (discard) removes the draft and the file and saves nothing; a chosen name is used", async () => {
    const up = await startAndPut("mall.md", FILE);
    expect((await post(orgId, { action: "learn", ...up })).status).toBe(200);
    expect((await post(orgId, { action: "discard", ...up })).status).toBe(200);
    expect((await admin.db.storage.from(BUCKET).download(`${orgId}/${up.templateId}.md`)).error).not.toBeNull();
    expect((await adminClient().from("template_drafts").select("id").eq("id", up.templateId)).data ?? []).toHaveLength(0);
    expect((await post(orgId, { action: "save", templateId: up.templateId })).status).toBe(404);
    expect((await member.db.from("format_templates").select("id").eq("id", up.templateId)).data ?? []).toHaveLength(0);

    const named = await startAndPut("mall.md", FILE);
    expect((await post(orgId, { action: "learn", ...named })).status).toBe(200);
    const saved = await post(orgId, { action: "save", templateId: named.templateId, name: "  Höstens   möte " });
    expect(((await saved.json()) as { template: { name: string } }).template.name).toBe("Höstens möte");
  });

  it("an uppercase org id in the URL is the same org, never a 500", async () => {
    m.db = admin.db;
    const res = await post(orgId.toUpperCase(), { action: "start", name: "mall.md", size: 10 });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { uploadUrl: string }).uploadUrl).toContain(`${orgId}/`);
  });

  it("a file that is not what it claims is refused and deleted; Claude is never asked", async () => {
    const { templateId, kind } = await startAndPut("mall.docx", "inte ett Word-dokument");
    const res = await post(orgId, { action: "learn", templateId, kind });
    expect(res.status).toBe(422);
    expect(m.proposeFormat).not.toHaveBeenCalled();
    expect((await admin.db.storage.from(BUCKET).download(`${orgId}/${templateId}.docx`)).error).not.toBeNull();
  });

  it("a file with nothing to learn, or a failed learn, is deleted", async () => {
    const empty = await startAndPut("mall.txt", "bara en lång mening om ingenting som pågår, utan rubriker.");
    expect((await post(orgId, { action: "learn", ...empty })).status).toBe(422);
    expect((await admin.db.storage.from(BUCKET).download(`${orgId}/${empty.templateId}.txt`)).error).not.toBeNull();

    m.proposeFormat.mockResolvedValue({ ok: false, error: "spend" });
    const spent = await startAndPut("mall.md", FILE);
    expect((await post(orgId, { action: "learn", ...spent })).status).toBe(503);
    expect((await admin.db.storage.from(BUCKET).download(`${orgId}/${spent.templateId}.md`)).error).not.toBeNull();
  });

  it("a full org (20 templates) is refused before Claude is asked, and the file deleted", async () => {
    const full = await createOrg(admin.db, "Padelklubben Full");
    if (!full.ok) throw new Error("org");
    const db = adminClient();
    for (let i = 0; i < 20; i++) {
      const { data } = await db.from("format_profiles").insert({ org_id: full.id, kind: "learned", profile: LEARNED }).select("id").single();
      await db.from("format_templates").insert({ org_id: full.id, format_profile_id: data!.id, name: `Mall ${i}` });
    }
    m.db = admin.db;
    const start = (await (await post(full.id, { action: "start", name: "mall.md", size: FILE.length })).json()) as { templateId: string; kind: string; uploadUrl: string; contentType: string };
    expect((await fetch(start.uploadUrl, { method: "PUT", headers: { "content-type": start.contentType }, body: FILE })).ok).toBe(true);
    const res = await post(full.id, { action: "learn", templateId: start.templateId, kind: start.kind });
    expect(res.status).toBe(409);
    expect(m.proposeFormat).not.toHaveBeenCalled();
    expect((await admin.db.storage.from(BUCKET).download(`${full.id}/${start.templateId}.md`)).error).not.toBeNull();
  });

  it("an org that kept its documents in Simon Says (\"Ladda upp\") uploads too: since PR D every org's template shapes its document", async () => {
    const docless = await createOrg(admin.db, "Bokcirkeln Utan Drive");
    if (!docless.ok) throw new Error("org");
    await adminClient().from("orgs").update({ doc_mode: "simon_says" }).eq("id", docless.id);
    m.db = admin.db;
    const res = await post(docless.id, { action: "start", name: "mall.md", size: 10 });
    expect(res.status).toBe(200);
    expect((await res.json()) as { templateId?: string }).toHaveProperty("templateId");
  });

  it("rename and delete: the name is checked; delete removes the file and the template from the list", async () => {
    const { templateId, kind } = await startAndPut("andra.md", FILE);
    await learnAndSave(orgId, { templateId, kind });
    m.db = admin.db;
    expect((await onTemplate("PATCH", orgId, templateId, { name: "Standard" })).status).toBe(400);
    expect((await onTemplate("PATCH", orgId, templateId, { name: "" })).status).toBe(400);
    expect((await onTemplate("PATCH", orgId, templateId, { name: "Protokoll bokcirkeln" })).status).toBe(409);
    expect((await onTemplate("PATCH", orgId, templateId, { name: "Vårmöte" })).status).toBe(200);
    expect((await member.db.from("format_templates").select("name").eq("id", templateId).single()).data?.name).toBe("Vårmöte");

    expect((await onTemplate("DELETE", orgId, templateId)).status).toBe(200);
    expect((await admin.db.storage.from(BUCKET).download(`${orgId}/${templateId}.md`)).error).not.toBeNull();
    const { data: live } = await member.db.from("format_templates").select("id").eq("id", templateId).is("deleted_at", null);
    expect(live ?? []).toHaveLength(0);
    expect((await onTemplate("GET", orgId, templateId)).status).toBe(404);
    expect((await onTemplate("DELETE", orgId, templateId)).status).toBe(404);
  });
});
