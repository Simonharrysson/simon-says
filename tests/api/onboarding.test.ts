import { beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import sharp from "sharp";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminClient, createTestUser, hasLocalSupabase, type TestUser } from "@/test/local-supabase";
import { createOrg, joinOrg } from "@/lib/db/orgs";

// Onboarding routes (todo #5) against the local stack as real signed-in users. Google and Claude
// are mocked; the förening and its stadgar are fictional.
const m = vi.hoisted(() => ({
  db: null as SupabaseClient | null,
  getGoogleAuth: vi.fn(async () => ({})),
  filesGet: vi.fn(),
  filesExport: vi.fn(),
  extract: vi.fn(),
}));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => m.db }));
vi.mock("@/lib/google/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/google/client")>()),
  getGoogleAuth: m.getGoogleAuth,
}));
vi.mock("@/lib/google/drive-account", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/google/drive-account")>()),
  // No förening Drive account here (0070): the admin's own grant, as before (lib/google/drive-account.test.ts covers the rest).
  pickerAuth: async (userId: string) => ({ auth: await (m.getGoogleAuth as (id: string) => unknown)(userId), account: null }),
}));
vi.mock("@/lib/google/docs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/google/docs")>()),
  driveApi: () => ({ files: { get: m.filesGet, export: m.filesExport } }),
}));
vi.mock("@/lib/formats/stadgar", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/formats/stadgar")>()),
  extractArsmoteItems: m.extract,
}));

const stadgar = (await import("@/app/api/orgs/[id]/onboarding/stadgar/route")).POST;
const formats = (await import("@/app/api/orgs/[id]/onboarding/formats/route")).POST;
const logo = await import("@/app/api/orgs/[id]/logo/route");
const originalRoute = await import("@/app/api/orgs/[id]/logo/original/route");
const { orgDefaultFormat } = await import("@/lib/formats/store");
const profile = async (id: string) => (await adminClient().from("format_profiles").select("profile").eq("id", id).single()).data!.profile as { requiredItems: string[]; fixedAgendaItems: { label: string }[] };

const json = (url: string, body: unknown) =>
  new NextRequest(url, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const PNG: Uint8Array<ArrayBuffer> = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13]);

describe.skipIf(!hasLocalSupabase)("onboarding routes", () => {
  let admin: TestUser;
  let member: TestUser;
  let orgId: string;

  beforeAll(async () => {
    [admin, member] = await Promise.all([createTestUser("obr-adm"), createTestUser("obr-mem")]);
    const r = await createOrg(admin.db, "Rutt-föreningen");
    if (!r.ok) throw new Error("org");
    orgId = r.id;
    const { data } = await adminClient().from("orgs").select("invite_code").eq("id", orgId).single();
    await joinOrg(member.db, data!.invite_code as string);
  });

  it("stadgar: one call gives the årsmöte's agenda only; members are refused", async () => {
    m.filesGet.mockResolvedValue({ data: { mimeType: "application/vnd.google-apps.document" } });
    m.filesExport.mockResolvedValue({ data: "§ 7 Årsmöte. Vid årsmötet behandlas …" });
    m.extract.mockResolvedValue({ ok: true, items: ["Mötets öppnande", "Val av revisorer"], usage: {} });
    m.db = member.db;
    expect((await stadgar(json("https://x.test", { fileId: "abcdefghijklmnop12345" }), ctx(orgId))).status).toBe(403);
    m.db = admin.db;
    const res = await stadgar(json("https://x.test", { fileId: "abcdefghijklmnop12345" }), ctx(orgId));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ arsmote: ["Mötets öppnande", "Val av revisorer"] });
    expect(m.extract).toHaveBeenCalledTimes(1);
  });

  it("formats: Veckomöte becomes the default; the stadgar's årsmöte is stored beside it, no board items (todo #15)", async () => {
    m.db = admin.db;
    // An older browser tab may still send `board`: ignored, never stored.
    const res = await formats(json("https://x.test", { weekly: true, board: ["Fråga om beslutsmässighet"], arsmote: ["Mötets öppnande", "Val av revisorer"] }), ctx(orgId));
    expect(res.status).toBe(200);
    expect((await orgDefaultFormat(admin.db, orgId)).profile.kind).toBe("veckomote");
    const { data: org } = await adminClient().from("orgs").select("styrelse_format_id, arsmote_format_id").eq("id", orgId).single();
    expect(org!.styrelse_format_id).toBeNull();
    const ars = await profile(org!.arsmote_format_id as string);
    expect(ars?.fixedAgendaItems.map((i) => i.label)).toEqual(["Mötets öppnande", "Val av revisorer", "Övriga frågor", "Mötets avslutande"]);
    const { count } = await adminClient().from("format_profiles").select("id", { count: "exact", head: true }).eq("org_id", orgId).eq("kind", "styrelseprotokoll");
    expect(count).toBe(0);

    m.db = member.db;
    expect((await formats(json("https://x.test", { weekly: true }), ctx(orgId))).status).toBe(403);
  });

  it("icon (0076): admins save a re-encoded 512 square, the original, crop and background; members read the icon, never the original; SVG and bad crops are refused", async () => {
    const square = new Uint8Array(await sharp({ create: { width: 512, height: 512, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 1 } } }).png().toBuffer());
    const original = new Uint8Array(await sharp({ create: { width: 1200, height: 300, channels: 4, background: { r: 10, g: 10, b: 10, alpha: 0.5 } } }).png().toBuffer());
    const form = (fields: Record<string, Uint8Array<ArrayBuffer> | string>) => {
      const f = new FormData();
      for (const [k, v] of Object.entries(fields)) {
        if (typeof v === "string") f.set(k, v);
        else f.set(k, new Blob([v], { type: "image/png" }), k);
      }
      return new NextRequest("https://x.test", { method: "POST", body: f });
    };
    const crop = JSON.stringify({ cx: 0.4, cy: 0.5, zoom: 2 });
    m.db = member.db;
    expect((await logo.POST(form({ icon: square, crop, bg: "#ffffff" }), ctx(orgId))).status).toBe(403);
    m.db = admin.db;
    expect((await logo.POST(form({ icon: new TextEncoder().encode("<svg/>") as Uint8Array<ArrayBuffer> }), ctx(orgId))).status).toBe(400);
    expect((await logo.POST(form({ icon: PNG }), ctx(orgId))).status).toBe(400); // PNG magic, no image
    expect((await logo.POST(form({ icon: square, crop: "{\"cx\":0.5}", bg: "#ffffff" }), ctx(orgId))).status).toBe(400);
    expect((await logo.POST(form({ icon: square, crop, bg: "url(x)" }), ctx(orgId))).status).toBe(400);
    const ok = await logo.POST(form({ icon: square, original, crop, bg: "#ffffff" }), ctx(orgId));
    expect(ok.status).toBe(200);
    const body = await ok.json();
    expect(body).toMatchObject({ crop: { cx: 0.4, cy: 0.5, zoom: 2 }, bg: "#ffffff" });
    expect(body.originalAt).toBeTruthy();
    const { data: row } = await adminClient().from("orgs").select("icon_crop, icon_bg, icon_original_at").eq("id", orgId).single();
    expect(row).toMatchObject({ icon_crop: { cx: 0.4, cy: 0.5, zoom: 2 }, icon_bg: "#ffffff" });

    m.db = member.db;
    const got = await logo.GET(new NextRequest("https://x.test"), ctx(orgId));
    expect(got.status).toBe(200);
    expect(got.headers.get("content-type")).toBe("image/webp");
    expect((await sharp(Buffer.from(await got.arrayBuffer())).metadata()).width).toBe(512);
    expect((await originalRoute.GET(new NextRequest("https://x.test"), ctx(orgId))).status).toBe(404);
    m.db = admin.db;
    const orig = await originalRoute.GET(new NextRequest("https://x.test"), ctx(orgId));
    expect(orig.status).toBe(200);
    expect((await sharp(Buffer.from(await orig.arrayBuffer())).metadata()).width).toBe(1200);

    // Re-editing sends no original: the one on file stays.
    const again = await logo.POST(form({ icon: square, crop: JSON.stringify({ cx: 0.5, cy: 0.5, zoom: 1 }), bg: "transparent" }), ctx(orgId));
    expect((await again.json()).originalAt).toBe(body.originalAt);
    // An older tab's whole logo (no crop): the original no longer matches, so it's dropped.
    const legacy = await logo.POST(form({ logo: original }), ctx(orgId));
    expect(legacy.status).toBe(200);
    expect((await legacy.json()).originalAt).toBeNull();

    expect((await logo.DELETE(new NextRequest("https://x.test", { method: "DELETE" }), ctx(orgId))).status).toBe(200);
    const { data } = await adminClient().from("orgs").select("logo_updated_at, icon_crop, icon_bg, icon_original_at").eq("id", orgId).single();
    expect(data).toEqual({ logo_updated_at: null, icon_crop: null, icon_bg: null, icon_original_at: null });
  });
});
