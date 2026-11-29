import { NextResponse, type NextRequest } from "next/server";
import { isUuid } from "@/lib/db/ids";
import { myRole } from "@/lib/db/orgs";
import { ORIGINAL_BUCKET, originalPath } from "@/lib/orgs/icon";
import { sniffImage } from "@/lib/orgs/logo";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

// The icon's original upload (0076), for "Redigera ikon" only: admins of the org, as themselves
// (the bucket's policies decide too). Anyone else gets a plain 404.

const noStore = { "cache-control": "no-store" };

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) return new NextResponse(null, { status: 404, headers: noStore });
  const db = await createSupabaseServerClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user || (await myRole(db, id)) !== "admin") return new NextResponse(null, { status: 404, headers: noStore });
  const { data, error } = await db.storage.from(ORIGINAL_BUCKET).download(originalPath(id));
  if (error || !data) return new NextResponse(null, { status: 404, headers: noStore });
  const bytes = new Uint8Array(await data.arrayBuffer());
  const type = sniffImage(bytes);
  if (!type) return new NextResponse(null, { status: 404, headers: noStore });
  return new NextResponse(bytes, {
    headers: {
      "content-type": type,
      // Versioned (?v=), private: a new original is a new URL.
      "cache-control": "private, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
    },
  });
}
