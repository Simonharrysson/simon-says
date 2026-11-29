import type { SupabaseClient } from "@supabase/supabase-js";
import { createHash } from "node:crypto";
import { ORIGINAL_BUCKET, cropJson, originalPath } from "./icon";
import { legacyIcon } from "./icon-server";
import { LOGO_BUCKET, logoPath } from "./logo";

// The one-off backfill for logos from before 0076 (scripts/backfill-org-icons.ts runs it with the
// service role, once, by hand). Each stored logo with no background chosen (icon_bg is null)
// becomes the square icon "Redigera ikon" would open on (lib/orgs/icon-server.ts legacyIcon), the
// old file kept as the original. Idempotent: done and failed rows both get a background, so a
// second run finds nothing.
//
// Never a cache race and never a row whose logo changed meanwhile:
// 1. the logo is read with its version (logo_updated_at);
// 2. just before writing, the row and the stored bytes are checked again (same version, still no
//    background, same bytes); anything else is skipped untouched;
// 3. the original and the new icon bytes are written, and only then
// 4. the version is bumped, conditionally (same version, still no background), so pages switch
//    to the new URL only once the new bytes are there.
// A logo that can't be read or decoded is marked (icon_bg 'transparent', no crop, no original):
// shown as it is, never retried; an admin can still open it in "Redigera ikon".

export interface BackfillSummary {
  done: number;
  skipped: number;
  failed: number;
}

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

async function storedLogo(db: SupabaseClient, id: string): Promise<Uint8Array | null> {
  const { data } = await db.storage.from(LOGO_BUCKET).download(logoPath(id));
  return data ? new Uint8Array(await data.arrayBuffer()) : null;
}

export async function backfillOrgIcons(
  db: SupabaseClient,
  opts: { dryRun?: boolean; log?: (line: string) => void; /** Tests: runs between the read and the writes. */ beforeWrite?: (id: string) => Promise<void> } = {},
): Promise<BackfillSummary> {
  const log = opts.log ?? (() => {});
  const sum: BackfillSummary = { done: 0, skipped: 0, failed: 0 };
  const { data: rows, error } = await db.from("orgs").select("id, logo_updated_at").not("logo_updated_at", "is", null).is("icon_bg", null);
  if (error) throw new Error(`backfill: list: ${error.message}`);

  for (const row of (rows ?? []) as { id: string; logo_updated_at: string }[]) {
    const { id, logo_updated_at: version } = row;
    /** A conditional update: only while the row has the version read and still no background. */
    const unchanged = (fields: Record<string, unknown>) => db.from("orgs").update(fields).eq("id", id).eq("logo_updated_at", version).is("icon_bg", null).select("id");
    const bytes = await storedLogo(db, id);
    const r = bytes ? await legacyIcon(bytes) : null;
    if (!bytes || !r || !r.original.ok) {
      if (opts.dryRun) {
        log(`${id}: would mark as failed`);
        sum.failed++;
        continue;
      }
      const { data } = await unchanged({ icon_bg: "transparent", icon_crop: null, icon_original_at: null });
      if (data?.length) {
        log(`${id}: failed (${bytes ? "can't decode" : "no stored logo"}), marked: shown as it is`);
        sum.failed++;
      } else {
        log(`${id}: skipped (changed meanwhile)`);
        sum.skipped++;
      }
      continue;
    }
    if (opts.dryRun) {
      log(`${id}: would set ${r.bg}, zoom ${r.crop.zoom.toFixed(2)}`);
      sum.done++;
      continue;
    }
    await opts.beforeWrite?.(id);
    // Still the same logo and still untouched?
    const { data: now } = await db.from("orgs").select("logo_updated_at, icon_bg").eq("id", id).maybeSingle();
    const again = await storedLogo(db, id);
    if (!now || now.logo_updated_at !== version || now.icon_bg != null || !again || sha(again) !== sha(bytes)) {
      log(`${id}: skipped (changed meanwhile)`);
      sum.skipped++;
      continue;
    }
    const up1 = await db.storage.from(ORIGINAL_BUCKET).upload(originalPath(id), r.original.bytes, { contentType: r.original.type, upsert: true, cacheControl: "60" });
    if (up1.error) {
      log(`${id}: failed (original: ${up1.error.message.slice(0, 120)}), will retry next run`);
      sum.failed++;
      continue;
    }
    const up2 = await db.storage.from(LOGO_BUCKET).upload(logoPath(id), r.icon, { contentType: "image/webp", upsert: true, cacheControl: "60" });
    if (up2.error) {
      log(`${id}: failed (icon: ${up2.error.message.slice(0, 120)}), will retry next run`);
      sum.failed++;
      continue;
    }
    const at = new Date().toISOString();
    const { data } = await unchanged({ icon_bg: r.bg, icon_crop: cropJson(r.crop), icon_original_at: at, logo_updated_at: at });
    if (data?.length) {
      log(`${id}: done (${r.bg})`);
      sum.done++;
    } else {
      // Changed in the instant between the check and the write: an admin saved a new icon,
      // which wrote its own bytes after ours, so theirs stand.
      log(`${id}: skipped (changed meanwhile)`);
      sum.skipped++;
    }
  }
  return sum;
}
