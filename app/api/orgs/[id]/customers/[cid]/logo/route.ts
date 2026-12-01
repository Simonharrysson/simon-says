import { NextResponse, type NextRequest } from "next/server";
import { apiT } from "@/lib/i18n/api";
import { customerLogoPath, normalizeUpload, saveCustomerLogo, UPLOAD_MAX_BYTES } from "@/lib/customers/logos";
import { customerAccess } from "@/lib/customers/route-kit";
import { LOGO_BUCKET } from "@/lib/orgs/logo";
import { supabaseAdmin } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

// A customer's icon (0086): read by whoever may read the customer (RLS on contexts, checked as the
// viewer first), "Byt logga" by admins. Stored and read with the service role at a fixed path.

const noStore = { "cache-control": "no-store" };
const fail = (error: string, status: number, message: string) => NextResponse.json({ error, message }, { status, headers: noStore });

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string; cid: string }> }) {
  const { id, cid } = await params;
  const access = await customerAccess(id, cid);
  if (!access.ok || !access.customer.logo_at) return new NextResponse(null, { status: 404, headers: noStore });
  const { data, error } = await supabaseAdmin().storage.from(LOGO_BUCKET).download(customerLogoPath(id, cid));
  if (error || !data) return new NextResponse(null, { status: 404, headers: noStore });
  const bytes = new Uint8Array(await data.arrayBuffer());
  // Only ever the PNG the server wrote.
  if (!(bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47)) return new NextResponse(null, { status: 404, headers: noStore });
  return new NextResponse(bytes, {
    headers: {
      "content-type": "image/png",
      // The URL carries the version (?v=); private: only those who may read the customer.
      "cache-control": "private, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'",
    },
  });
}

/** "Byt logga": an admin's image (PNG/JPEG/WebP), re-encoded as a PNG. → `{ logoAt }`. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string; cid: string }> }) {
  const t = apiT(request);
  const { id, cid } = await params;
  const access = await customerAccess(id, cid);
  if (!access.ok) return access.status === 401 ? fail("unauthenticated", 401, t("api.unauthenticated")) : fail("not_found", 404, t("api.customerNotFound"));
  if (access.role !== "admin") return fail("forbidden", 403, t("api.customerAdminsOnly"));
  const form = await request.formData().catch(() => null);
  const file = form?.get("logo");
  if (!(file instanceof Blob)) return fail("bad_request", 400, t("api.pickImage"));
  if (file.size > UPLOAD_MAX_BYTES) return fail("too_large", 413, t("api.customerLogoTooLarge"));
  const png = await normalizeUpload(new Uint8Array(await file.arrayBuffer()));
  if (!png) return fail("unsupported_type", 400, t("api.imageType"));
  const at = await saveCustomerLogo(id, cid, png);
  if (!at) return fail("save_failed", 500, t("api.customerSaveFailed"));
  return NextResponse.json({ logoAt: at }, { headers: noStore });
}
