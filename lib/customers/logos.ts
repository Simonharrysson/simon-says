import "server-only";
import sharp from "sharp";
import { e2eWebRoot } from "@/lib/e2e/guard";
import { LOGO_BUCKET, sniffImage } from "@/lib/orgs/logo";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { fetchSiteIcon, ICON_SIZE } from "./site-icon";

// Customer icons (0086), stored privately next to the org's own icon: `org-logos/<org id>/customers/<id>`
// (a 128 px PNG). Written and read by the server only (service role): the bucket's policies match
// `<org id>/logo` only, and the routes check first that the viewer may read the customer (RLS).

export const customerLogoPath = (orgId: string, customerId: string) => `${orgId}/customers/${customerId}`;
export const customerLogoUrl = (orgId: string, customerId: string, at: string | null) =>
  at ? `/api/orgs/${orgId}/customers/${customerId}/logo?v=${encodeURIComponent(Date.parse(at).toString(36))}` : null;

/** An uploaded image ("Byt logga"): at most this big before it is re-encoded. */
export const UPLOAD_MAX_BYTES = 5 * 1024 * 1024;

/** An admin's upload → a 128 px PNG, or null (not PNG/JPEG/WebP, undecodable). */
export async function normalizeUpload(bytes: Uint8Array): Promise<Uint8Array | null> {
  if (bytes.byteLength > UPLOAD_MAX_BYTES || !sniffImage(bytes)) return null;
  try {
    const out = await sharp(bytes, { limitInputPixels: 40_000_000, animated: false })
      .rotate()
      .resize(ICON_SIZE * 2, ICON_SIZE * 2, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .png({ compressionLevel: 9 })
      .toBuffer();
    return new Uint8Array(out);
  } catch {
    return null;
  }
}

/** Stores the icon and stamps the customer (service role; the caller checked the viewer). */
export async function saveCustomerLogo(orgId: string, customerId: string, png: Uint8Array): Promise<string | null> {
  const db = supabaseAdmin();
  const { error } = await db.storage.from(LOGO_BUCKET).upload(customerLogoPath(orgId, customerId), png, { contentType: "image/png", upsert: true, cacheControl: "60" });
  if (error) {
    console.error(`customers: logo upload: ${error.message}`.slice(0, 200));
    return null;
  }
  const at = new Date().toISOString();
  const { error: e2 } = await db.from("contexts").update({ logo_at: at, logo_tried_at: at }).eq("id", customerId).eq("org_id", orgId);
  if (e2) console.error(`customers: logo stamp: ${e2.code ?? e2.message}`.slice(0, 200));
  return e2 ? null : at;
}

/** Days between icon attempts on a site that had none (and the claim's window). */
export const LOGO_RETRY_DAYS = 14;

/**
 * Fetches the customer's icon from its own site (lib/customers/site-icon.ts) and stores it. Claimed
 * first: the attempt is stamped (logo_tried_at) only if nobody tried within LOGO_RETRY_DAYS, so
 * many page views start one fetch, and a site without an icon isn't asked again for a while. → logo_at.
 */
export async function refreshCustomerLogo(orgId: string, customerId: string, host: string, now = new Date()): Promise<string | null> {
  const cutoff = new Date(now.getTime() - LOGO_RETRY_DAYS * 86_400_000).toISOString();
  const { data: claim, error } = await supabaseAdmin()
    .from("contexts")
    .update({ logo_tried_at: now.toISOString() })
    .eq("id", customerId)
    .eq("org_id", orgId)
    .is("logo_at", null)
    .or(`logo_tried_at.is.null,logo_tried_at.lt.${cutoff}`)
    .select("id");
  if (error) {
    console.error(`customers: logo claim: ${error.code ?? error.message}`.slice(0, 200));
    return null;
  }
  if (!claim?.length) return null;
  const r = await fetchSiteIcon(host, { e2eRoot: e2eWebRoot() });
  if (r.ok) return saveCustomerLogo(orgId, customerId, r.png);
  console.info(`customers: no icon (${r.reason})`);
  return null;
}

/** Removes every customer icon of an org (the org is being deleted; storage is not under its cascade). */
export async function removeCustomerLogos(orgId: string): Promise<void> {
  const db = supabaseAdmin();
  const { data } = await db.storage.from(LOGO_BUCKET).list(`${orgId}/customers`, { limit: 1000 });
  const paths = (data ?? []).map((f) => `${orgId}/customers/${f.name}`);
  if (paths.length) await db.storage.from(LOGO_BUCKET).remove(paths);
}
