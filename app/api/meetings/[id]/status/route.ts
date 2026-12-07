import { NextResponse, type NextRequest } from "next/server";
import { isUuid } from "@/lib/db/ids";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const noStore = { "cache-control": "no-store" };

/**
 * A meeting's status (`live`, `ending`, `done`, `abandoned`) and nothing else, for a page that waits
 * on it (components/views/RefreshWhile.tsx: the Nästa möte card while the notes are finished). One
 * small read as the signed-in user: RLS answers only for a meeting they may see (anyone else gets
 * the same 404 as an unknown id), so a poll costs a row, never a page render.
 */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401, headers: noStore });
  if (!isUuid(id)) return NextResponse.json({ error: "not_found" }, { status: 404, headers: noStore });
  const { data, error } = await supabase.from("meetings").select("status").eq("id", id).maybeSingle();
  if (error) return NextResponse.json({ error: "failed" }, { status: 500, headers: noStore });
  if (!data) return NextResponse.json({ error: "not_found" }, { status: 404, headers: noStore });
  return NextResponse.json({ status: (data as { status: string }).status }, { headers: noStore });
}
