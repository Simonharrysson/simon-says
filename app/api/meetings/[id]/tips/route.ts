import { NextResponse, type NextRequest } from "next/server";
import { isUuid } from "@/lib/db/ids";
import { memberRole } from "@/lib/db/orgs";
import { dayUsd } from "@/lib/db/usage";
import { getEnv } from "@/lib/env";
import { loadMyLocale } from "@/lib/i18n/user-locale";
import { fetchTips, MAX_TIP_CALLS, MIN_NEW_CHARS, MIN_TIP_GAP_MS, SPEND_HEADROOM, WINDOW_MS, type TipLine } from "@/lib/live/tips";
import { canRunMeeting } from "@/lib/meetings/access";
import { resolveSpeaker, type SpeakerMapRow } from "@/lib/segments/resolve";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const noStore = { "cache-control": "no-store" };
const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers: noStore });
/** No tips this time, and why (the page just asks again later). */
const none = (skipped: string) => NextResponse.json({ tips: [], skipped }, { headers: noStore });

/** How many recent runs are read for the window (a few minutes of talk). */
const RECENT_RUNS = 200;

/**
 * "Tips från Claude": 0–2 short private pointers for the person who started the meeting, from the
 * last minutes of talk and the current notes. Only the starter (403 for anyone else, also other
 * members), only a live, unpaused, real meeting. Capped per meeting (MAX_TIP_CALLS) and spaced
 * (MIN_TIP_GAP_MS) on the server, skipped when the talk hasn't moved, and never when today's Claude
 * spend is near the cap (the notes come first). The tips are returned once and never stored: the
 * only trace is a count-only `tip` event (0084). Body: `{ shown?: string[] }` (tips already shown).
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return fail("unauthenticated", 401);
  if (!isUuid(id)) return fail("not_found", 404);
  // As the user: RLS hides meetings of other orgs.
  const { data: meeting, error } = await supabase.from("meetings").select("id, org_id, started_by, status, is_test").eq("id", id).maybeSingle();
  if (error) throw new Error(`tips: meeting: ${error.message}`);
  if (!meeting) return fail("not_found", 404);
  if (!canRunMeeting(await memberRole(supabase, meeting.org_id as string, user.id))) return fail("not_member", 403);
  // Private to the person running the meeting: never another member's screen.
  if (meeting.started_by !== user.id) return fail("not_starter", 403);
  if (meeting.is_test) return fail("test_meeting", 409);
  if (meeting.status !== "live") return fail("not_live", 409);

  const body = (await request.json().catch(() => null)) as { shown?: unknown } | null;
  const shown = Array.isArray(body?.shown) ? body!.shown.filter((s): s is string => typeof s === "string").slice(-6).map((s) => s.slice(0, 200)) : [];

  const env = getEnv();
  if (env.KILL_SWITCH) return none("off");
  const db = supabaseAdmin();
  const { data: events, error: ee } = await db
    .from("meeting_events")
    .select("kind, at")
    .eq("meeting_id", meeting.id)
    .in("kind", ["tip", "paused", "unpaused"])
    .order("at", { ascending: false })
    .limit(200);
  if (ee) throw new Error(`tips: events: ${ee.message}`);
  const list = (events ?? []) as { kind: string; at: string }[];
  const pause = list.find((e) => e.kind === "paused" || e.kind === "unpaused");
  if (pause?.kind === "paused") return none("paused");
  const calls = list.filter((e) => e.kind === "tip");
  // Cheap early outs; the binding check is the atomic claim below.
  if (calls.length >= MAX_TIP_CALLS) return none("cap");
  const lastAt = calls[0] ? Date.parse(calls[0].at) : null;
  if (lastAt !== null && Date.now() - lastAt < MIN_TIP_GAP_MS) return none("soon");
  if ((await dayUsd()) >= env.GLOBAL_DAILY_USD * SPEND_HEADROOM) return none("spend");

  const [segRes, mapRes, notesRes] = await Promise.all([
    db
      .from("segments")
      .select("el_session_id, speaker, text, start_ms, created_at")
      .eq("meeting_id", meeting.id)
      .order("created_at", { ascending: false })
      .limit(RECENT_RUNS),
    db.from("speaker_map").select("el_session_id, speaker_label, display_name, person_id, merged_into_label, needs_confirm").eq("meeting_id", meeting.id),
    db.from("note_items").select("section, text, owner, position").eq("meeting_id", meeting.id).eq("deleted_by_human", false).order("position"),
  ]);
  for (const [what, r] of Object.entries({ segRes, mapRes, notesRes })) if (r.error) throw new Error(`tips: ${what}: ${r.error.message}`);
  const runs = ((segRes.data ?? []) as { el_session_id: string; speaker: string; text: string; start_ms: number; created_at: string }[]).reverse();
  // The topic has to have moved: enough new talk since the last tips.
  const fresh = runs.filter((r) => lastAt === null || Date.parse(r.created_at) > lastAt).reduce((n, r) => n + r.text.length, 0);
  if (fresh < MIN_NEW_CHARS) return none("quiet");
  const latest = Math.max(...runs.map((r) => Number(r.start_ms)));
  type MapRow = SpeakerMapRow & { el_session_id: string; needs_confirm?: boolean | null };
  const bySession = new Map<string, MapRow[]>();
  for (const r of (mapRes.data ?? []) as MapRow[]) bySession.set(r.el_session_id, [...(bySession.get(r.el_session_id) ?? []), r]);
  // A confirmed name, else a neutral "Talare n" (a guess waiting for "Stämmer" is never a fact).
  const neutral = new Map<string, string>();
  const lines: TipLine[] = runs
    .filter((r) => Number(r.start_ms) >= latest - WINDOW_MS)
    .map((r) => {
      const rows = bySession.get(r.el_session_id) ?? [];
      const res = resolveSpeaker(rows, r.speaker);
      const row = rows.find((x) => x.speaker_label === res.label);
      if (res.displayName !== res.label && !row?.needs_confirm) return { who: res.displayName, text: r.text };
      const key = `${r.el_session_id}::${res.label}`;
      if (!neutral.has(key)) neutral.set(key, `Talare ${neutral.size + 1}`);
      return { who: neutral.get(key)!, text: r.text };
    });
  // Prompt text (English, like every prompt), never shown.
  const label: Record<string, string> = { decision: "Decision", action: "Task", now: "Now discussing" };
  const notes = ((notesRes.data ?? []) as { section: string; text: string; owner: string | null }[])
    .filter((n) => n.section !== "attendees")
    .map((n) => `${label[n.section] ?? n.section}: ${n.text}${n.owner ? ` (${n.owner})` : ""}`);

  // Claim the call atomically (cap and spacing under a lock, count-only event), so two tabs or a
  // retry never both pass; a failed call gives its claim back.
  const { data: claim, error: ce } = await db.rpc("claim_tip", {
    p_meeting_id: meeting.id,
    p_max: MAX_TIP_CALLS,
    p_gap_seconds: Math.round(MIN_TIP_GAP_MS / 1000),
  });
  if (ce) throw new Error(`tips: claim: ${ce.message}`);
  const claimed = claim as { status: string; id?: number };
  if (claimed.status !== "ok") return none(claimed.status === "cap" ? "cap" : "soon");
  let r: Awaited<ReturnType<typeof fetchTips>> | null = null;
  try {
    const locale = (await loadMyLocale(supabase, user.id)) ?? "sv";
    r = await fetchTips(meeting.org_id as string, { lines, notes, shown, locale });
  } finally {
    // Any outcome but tips (a failed call, or one that threw) gives the claim back.
    if (!r?.ok) {
      const { error: de } = await db.from("meeting_events").delete().eq("id", claimed.id!);
      if (de) console.error(`tips ${meeting.id}: release: ${de.message}`);
    }
  }
  if (!r.ok) return none(r.reason === "spend" ? "spend" : "failed");
  return NextResponse.json({ tips: r.tips }, { headers: noStore });
}
