import { NextResponse, type NextRequest } from "next/server";
import { isUuid } from "@/lib/db/ids";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const noStore = { "cache-control": "no-store" };

/** How many corrected lines a poll returns at most (a meeting's cap is 20). */
const LIMIT = 50;

/**
 * Drift guard (0087): the meeting's lines that were re-heard in its language, with their new text,
 * so the live page can replace them and mark them "rättad". As the user: RLS shows only meetings
 * of their förening (segments_select), so anyone else gets an empty list or a 404.
 */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401, headers: noStore });
  if (!isUuid(id)) return NextResponse.json({ error: "not_found" }, { status: 404, headers: noStore });
  const { data, error } = await supabase
    .from("segments")
    .select("el_session_id, segment_index, run_index, text")
    .eq("meeting_id", id)
    .not("corrected_at", "is", null)
    .order("corrected_at", { ascending: false })
    .limit(LIMIT);
  if (error) throw new Error(`corrections: ${error.message}`);
  const corrections = (data ?? []).map((r) => ({ elSessionId: r.el_session_id as string, segmentIndex: r.segment_index as number, runIndex: r.run_index as number, text: r.text as string }));
  return NextResponse.json({ corrections }, { headers: noStore });
}
