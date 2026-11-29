import "server-only";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { ORIGINAL_BUCKET, cropJson, originalPath } from "./icon";
import { legacyIcon } from "./icon-server";
import { LOGO_BUCKET, logoPath } from "./logo";

// Logos from before 0076 (a logo, no background chosen) become square icons ONCE: a 512 square
// on the background their own pixels call for (white behind dark artwork on transparency, …),
// the old file kept as the original for "Redigera ikon". Pages run this before they render (so
// the HTML already carries the new URL, crop and background); the logo route is the backstop.
//
// With the service role: the member who happens to load the page may not write, and the result
// only re-renders that org's own stored image. Callers pass only orgs the user can already read.

export interface IconFields {
  id: string;
  logo_updated_at?: string | null;
  icon_bg?: string | null;
  icon_crop?: unknown;
  icon_original_at?: string | null;
}

const needsUpgrade = (o: IconFields) => Boolean(o.logo_updated_at) && o.icon_bg == null;

/**
 * Upgrades one org's legacy logo. The row is claimed first (only while it still has no background
 * and the same logo version), so of two concurrent upgrades one wins and the other changes
 * nothing; the winner then stores the original and the new icon. Null: nothing was upgraded.
 */
export async function upgradeLegacyIcon(id: string, stored: Uint8Array, version: string) {
  const r = await legacyIcon(stored);
  if (!r || !r.original.ok) return null;
  const admin = supabaseAdmin();
  const now = new Date().toISOString();
  const fields = { icon_bg: r.bg as string, icon_crop: cropJson(r.crop), icon_original_at: now, logo_updated_at: now };
  const { data: claimed, error } = await admin.from("orgs").update(fields).eq("id", id).is("icon_bg", null).eq("logo_updated_at", version).select("id");
  if (error || !claimed?.length) return null;
  const up1 = await admin.storage.from(ORIGINAL_BUCKET).upload(originalPath(id), r.original.bytes, { contentType: r.original.type, upsert: true, cacheControl: "60" });
  const up2 = await admin.storage.from(LOGO_BUCKET).upload(logoPath(id), r.icon, { contentType: "image/webp", upsert: true, cacheControl: "60" });
  if (up2.error) {
    console.error(`icon: legacy upgrade: ${up2.error.message}`.slice(0, 200));
    // Put the row back so the next read tries again; the old logo is still in place.
    await admin.from("orgs").update({ icon_bg: null, icon_crop: null, icon_original_at: null, logo_updated_at: version }).eq("id", id);
    return null;
  }
  // No original stored: the editor falls back to the icon itself (IconEditor's `fallback`).
  if (up1.error) console.error(`icon: legacy original: ${up1.error.message}`.slice(0, 200));
  return { icon: r.icon, fields };
}

/** Before a page renders: every org in `orgs` with a legacy logo upgraded, its fields updated in place. */
export async function upgradeLegacyIcons<T extends IconFields>(orgs: T[]): Promise<T[]> {
  const todo = orgs.filter(needsUpgrade);
  if (todo.length === 0) return orgs;
  const done = new Map<string, Awaited<ReturnType<typeof upgradeLegacyIcon>>>();
  await Promise.all(
    todo.map(async (o) => {
      try {
        const { data } = await supabaseAdmin().storage.from(LOGO_BUCKET).download(logoPath(o.id));
        if (!data) return;
        done.set(o.id, await upgradeLegacyIcon(o.id, new Uint8Array(await data.arrayBuffer()), o.logo_updated_at as string));
      } catch (e) {
        console.error(`icon: legacy upgrade: ${(e as Error).message}`.slice(0, 200));
      }
    }),
  );
  return orgs.map((o) => {
    const r = done.get(o.id);
    return r ? { ...o, ...r.fields } : o;
  });
}
