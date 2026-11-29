import { NextResponse, type NextRequest } from "next/server";
import { apiT } from "@/lib/i18n/api";
import type { Translator } from "@/lib/i18n/translator";
import { isUuid } from "@/lib/db/ids";
import { myRole } from "@/lib/db/orgs";
import { ORIGINAL_BUCKET, cropJson, originalPath, parseBg, parseCrop } from "@/lib/orgs/icon";
import { legacyIcon, normalizeIcon, normalizeOriginal, type Normalized } from "@/lib/orgs/icon-server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { LOGO_BUCKET, logoPath, sniffImage } from "@/lib/orgs/logo";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

// The org's icon (0035; Slack-style since 0076). Everything runs as the signed-in user, so the
// storage policies decide too: members read their org's icon, admins write it. "Redigera ikon"
// sends the 512×512 square it rendered (`icon`), the crop and background it was cut with, and on
// a new upload the original (`original`, kept for re-editing). Every image is checked and
// re-encoded here (lib/orgs/icon-server.ts): PNG/JPEG/WebP only, size and pixel limits.

const noStore = { "cache-control": "no-store" };

/**
 * The once-only upgrade of a pre-0076 logo, with the service role: the member reading it may not
 * write, and the result only re-renders the org's own stored image. The org row is claimed first
 * (only while it still has no background and the same logo version), so of two concurrent reads
 * one upgrades and the other serves the old bytes; the claimed one then stores the original and
 * the new icon. Returns the new icon's bytes, or null to serve the stored ones.
 */
async function upgradeLegacyIcon(id: string, stored: Uint8Array, version: string): Promise<Uint8Array | null> {
  const r = await legacyIcon(stored);
  if (!r || !r.original.ok) return null;
  const admin = supabaseAdmin();
  const now = new Date().toISOString();
  const { data: claimed, error } = await admin
    .from("orgs")
    .update({ icon_bg: r.bg, icon_crop: cropJson(r.crop), icon_original_at: now, logo_updated_at: now })
    .eq("id", id)
    .is("icon_bg", null)
    .eq("logo_updated_at", version)
    .select("id");
  if (error || !claimed?.length) return null;
  const up1 = await admin.storage.from(ORIGINAL_BUCKET).upload(originalPath(id), r.original.bytes, { contentType: r.original.type, upsert: true, cacheControl: "60" });
  const up2 = await admin.storage.from(LOGO_BUCKET).upload(logoPath(id), r.icon, { contentType: "image/webp", upsert: true, cacheControl: "60" });
  if (up1.error || up2.error) {
    console.error(`icon: legacy upgrade: ${(up1.error ?? up2.error)!.message}`.slice(0, 200));
    // Put the row back so the next read tries again; the old logo is still in place if the icon failed.
    if (up2.error) await admin.from("orgs").update({ icon_bg: null, icon_crop: null, icon_original_at: null, logo_updated_at: version }).eq("id", id);
    return up2.error ? null : r.icon;
  }
  return r.icon;
}
const fail = (error: string, status: number, message: string) => NextResponse.json({ error, message }, { status, headers: noStore });

async function admin(id: string, t: Translator) {
  const db = await createSupabaseServerClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return { db, res: fail("unauthenticated", 401, t("api.unauthenticated")) };
  if (!isUuid(id)) return { db, res: fail("not_found", 404, t("api.orgNotFound")) };
  const role = await myRole(db, id);
  if (!role) return { db, res: fail("not_found", 404, t("api.orgNotFound")) };
  if (role !== "admin") return { db, res: fail("forbidden", 403, t("api.iconAdminsOnly")) };
  return { db, res: null };
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const t = apiT(request);
  const { id } = await params;
  if (!isUuid(id)) return new NextResponse(null, { status: 404 });
  const db = await createSupabaseServerClient();
  const { data, error } = await db.storage.from(LOGO_BUCKET).download(logoPath(id));
  if (error || !data) return new NextResponse(null, { status: 404, headers: noStore });
  let bytes = new Uint8Array(await data.arrayBuffer());
  let type = sniffImage(bytes);
  if (!type) return new NextResponse(null, { status: 404, headers: noStore });
  // A logo from before 0076 (no background chosen yet): upgraded once, here, to a square icon
  // with a background from its own pixels, so dark artwork on transparency shows in dark mode.
  const { data: org } = await db.from("orgs").select("logo_updated_at, icon_bg").eq("id", id).maybeSingle();
  if (org?.logo_updated_at && org.icon_bg == null) {
    const upgraded = await upgradeLegacyIcon(id, bytes, org.logo_updated_at as string).catch(() => null);
    if (upgraded) {
      bytes = new Uint8Array(upgraded);
      type = "image/webp";
    }
  }
  return new NextResponse(bytes, {
    headers: {
      "content-type": type,
      // The URL carries the version (?v=): a new logo is a new URL. Private: members only.
      "cache-control": "private, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
    },
  });
}

const imageError = (r: Exclude<Normalized, { ok: true }>, t: Translator, original = false) =>
  r.error === "too_large"
    ? fail("too_large", 413, t(original ? "api.originalTooLarge" : "api.imageTooLarge"))
    : r.error === "unsupported_type"
      ? fail("unsupported_type", 400, t("api.imageType"))
      : fail("bad_image", 400, t("api.iconBadImage"));

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const t = apiT(request);
  const { id } = await params;
  const { db, res } = await admin(id, t);
  if (res) return res;
  const form = await request.formData().catch(() => null);
  // `logo`: an older browser tab (before 0076) sending the whole, uncropped logo.
  const file = form?.get("icon") ?? form?.get("logo");
  if (!(file instanceof Blob)) return fail("bad_request", 400, t("api.pickImage"));
  const icon = await normalizeIcon(new Uint8Array(await file.arrayBuffer()));
  if (!icon.ok) return imageError(icon, t);

  // The crop and background it was cut with (both or neither); none = an older tab's upload.
  const rawCrop = form?.get("crop");
  const rawBg = form?.get("bg");
  let crop = null;
  let bg = null;
  if (rawCrop != null || rawBg != null) {
    try {
      crop = parseCrop(JSON.parse(String(rawCrop)));
    } catch {
      crop = null;
    }
    bg = parseBg(rawBg);
    if (!crop || !bg) return fail("bad_request", 400, t("api.iconBadCrop"));
  }
  const rawOriginal = form?.get("original");
  if (rawOriginal != null && !(rawOriginal instanceof Blob)) return fail("bad_request", 400, t("api.pickImage"));
  const original = rawOriginal ? await normalizeOriginal(new Uint8Array(await rawOriginal.arrayBuffer())) : null;
  if (original && !original.ok) return imageError(original, t, true);

  const now = new Date().toISOString();
  // The original first, the icon next, the org row last: a failed step leaves the old icon showing.
  if (original?.ok) {
    const { error } = await db.storage.from(ORIGINAL_BUCKET).upload(originalPath(id), original.bytes, { contentType: original.type, upsert: true, cacheControl: "60" });
    if (error) {
      console.error(`icon: original: ${error.message}`.slice(0, 200));
      return fail("save_failed", 500, t("api.iconSaveFailed"));
    }
  }
  const { error } = await db.storage.from(LOGO_BUCKET).upload(logoPath(id), icon.bytes, { contentType: icon.type, upsert: true, cacheControl: "60" });
  if (error) {
    console.error(`icon: upload: ${error.message}`.slice(0, 200));
    return fail("save_failed", 500, t("api.iconSaveFailed"));
  }
  const update: Record<string, unknown> = { logo_updated_at: now, icon_crop: crop ? cropJson(crop) : null, icon_bg: bg };
  if (original?.ok) update.icon_original_at = now;
  // An older tab's whole logo has no crop: any original on file no longer matches it.
  else if (!crop) update.icon_original_at = null;
  const { data: row, error: orgError } = await db.from("orgs").update(update).eq("id", id).select("icon_original_at").single();
  if (orgError) {
    console.error(`icon: org: ${orgError.message}`.slice(0, 200));
    return fail("save_failed", 500, t("api.iconSaveFailed"));
  }
  return NextResponse.json({ updatedAt: now, originalAt: (row?.icon_original_at as string | null) ?? null, crop: update.icon_crop, bg }, { headers: noStore });
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const t = apiT(request);
  const { id } = await params;
  const { db, res } = await admin(id, t);
  if (res) return res;
  const { error } = await db.from("orgs").update({ logo_updated_at: null, icon_original_at: null, icon_crop: null, icon_bg: null }).eq("id", id);
  if (error) return fail("save_failed", 500, t("api.iconRemoveFailed"));
  const [{ error: rm }, { error: rmOriginal }] = await Promise.all([
    db.storage.from(LOGO_BUCKET).remove([logoPath(id)]),
    db.storage.from(ORIGINAL_BUCKET).remove([originalPath(id)]),
  ]);
  if (rm) console.error(`icon: remove: ${rm.message}`.slice(0, 200));
  if (rmOriginal) console.error(`icon: remove original: ${rmOriginal.message}`.slice(0, 200));
  return NextResponse.json({ ok: true }, { headers: noStore });
}
