import { NextResponse, type NextRequest } from "next/server";
import { isUuid } from "@/lib/db/ids";
import { memberRole } from "@/lib/db/orgs";
import { canRunMeeting } from "@/lib/meetings/access";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const noStore = { "cache-control": "no-store" };

/** How many corrected lines a poll returns at most (a meeting's cap is 20). */
const LIMIT = 50;

/**
 * Drift guard (0087): the meeting's lines that were re-heard in its language, with their new text,
 * so the live page can replace them and mark them "rättad". The meeting is read as the user (RLS
 * hides other orgs' meetings: 404) and only someone who may run it gets an answer; segments are
 * server-only (0019), so they are read with the service role after that check.
 */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401, headers: noStore });
  if (!isUuid(id)) return NextResponse.json({ error: "not_found" }, { status: 404, headers: noStore });
  const { data: meeting, error: me } = await supabase.from("meetings").select("id, org_id").eq("id", id).maybeSingle();
  if (me) throw new Error(`corrections: meeting: ${me.message}`);
  if (!meeting) return NextResponse.json({ error: "not_found" }, { status: 404, headers: noStore });
  if (!canRunMeeting(await memberRole(supabase, meeting.org_id as string, user.id))) return NextResponse.json({ error: "not_member" }, { status: 403, headers: noStore });
  const { data, error } = await supabaseAdmin()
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
