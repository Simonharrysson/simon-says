import { NextResponse, type NextRequest } from "next/server";
import { dayUsd } from "@/lib/db/usage";
import { isUuid } from "@/lib/db/ids";
import { getEnv } from "@/lib/env";
import { ensurePerson } from "@/lib/names/people";
import { validName } from "@/lib/names/validate";
import { runNameRound } from "@/lib/names/round";
import { loadSpeakerView, type SpeakerRow } from "@/lib/names/speakers";
import { resolveSpeaker } from "@/lib/segments/resolve";
import { memberRole } from "@/lib/db/orgs";
import { canRunMeeting, seesLiveTranscript } from "@/lib/meetings/access";
import { signalChannels } from "@/lib/realtime/topics";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { speakerKeys } from "@/components/live/types";
import { supabaseAdmin } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
// POST runs the name round (one short Claude call) inline.
export const maxDuration = 60;

const noStore = { "cache-control": "no-store" };
const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers: noStore });

interface MeetingRef {
  id: string;
  org_id: string;
  started_by: string | null;
  status: string;
  current_el_session_id: string | null;
  /** 0058: a video call names its sides (0097, lib/names/channels.ts). */
  capture_source?: string | null;
}

/** The meeting, if the signed-in user may run it (any member); else the error response. */
async function runnableMeeting(id: string): Promise<MeetingRef | Response> {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return fail("unauthenticated", 401);
  if (!isUuid(id)) return fail("not_found", 404);
  // As the user: RLS hides meetings of other orgs.
  const { data, error } = await supabase
    .from("meetings")
    .select("id, org_id, started_by, status, current_el_session_id, capture_source")
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(`speakers: meeting: ${error.message}`);
  if (!data) return fail("not_found", 404);
  if (!canRunMeeting(await memberRole(supabase, data.org_id as string, user.id))) return fail("not_member", 403);
  return data as MeetingRef;
}

/**
 * The speaker list: labels heard, their names, the org's people. Any member. Plus the recent
 * transcript runs (the live page's turns and quotes after a reload), but only for someone who may
 * see the transcript: the person who started the meeting (they are in the room, recording it), or
 * any member when the org shares its transcript (share_transcript). Segments stay server-only (0019).
 */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const meeting = await runnableMeeting((await params).id);
  if (meeting instanceof Response) return meeting;
  const transcript = await maySeeTranscript(meeting);
  // The live topic (0099_realtime.sql) only with transcript access: speakers, lines, corrections.
  const userId = transcript ? (await (await createSupabaseServerClient()).auth.getUser()).data.user?.id : undefined;
  const signals = userId ? await signalChannels(meeting.id, userId, { live: true }) : null;
  return NextResponse.json({ ...(await loadSpeakerView(meeting, transcript)), signals }, { headers: noStore });
}

async function maySeeTranscript(meeting: MeetingRef): Promise<boolean> {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (user && meeting.started_by === user.id) return true;
  const { data, error } = await supabaseAdmin().from("orgs").select("share_transcript, kind").eq("id", meeting.org_id).maybeSingle();
  if (error) throw new Error(`speakers: org: ${error.message}`);
  return seesLiveTranscript(false, data as { share_transcript?: boolean | null; kind?: string | null } | null);
}

/**
 * "Klar": run the name round now for the current session (also after the automatic one; it
 * only fills labels nobody has named). Any member, live meetings. Never fails on Claude:
 * `result` is ok | failed | busy | skipped (kill switch or daily cap), plus the speaker list.
 */
export async function POST(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const meeting = await runnableMeeting((await params).id);
  if (meeting instanceof Response) return meeting;
  if (meeting.status !== "live") return fail("not_live", 409);
  let result = "skipped";
  const env = getEnv();
  if (meeting.current_el_session_id && !env.KILL_SWITCH && (await dayUsd()) < env.GLOBAL_DAILY_USD) {
    result = (await runNameRound(meeting, meeting.current_el_session_id, { force: true })).status;
  }
  return NextResponse.json({ result, ...(await loadSpeakerView(meeting)) }, { headers: noStore });
}

/**
 * Name a speaker. Body `{ elSessionId, speakerLabel, personId?, displayName }`. Any member.
 * The label must have been heard in that session; it is resolved through merge aliases first;
 * the name is confirmed (needs_confirm off). With personId the person's own name is used.
 * Without it the name must look like a name (validName) and is matched to the org's people
 * (any case) or added to them (the starter confirmed it).
 * Applies to transcript lines written afterwards and to the notes from the next tick.
 * `{ elSessionId, speakerLabel, voiceOff: true }` ("Stämmer inte" on "även Simon (röst)", 0087):
 * no recognised voice names that entry's labels or lines in this meeting again; names stay.
 * `voiceOff: false` ("Röst avstängd · Ångra") turns the voice back on.
 */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const meeting = await runnableMeeting((await params).id);
  if (meeting instanceof Response) return meeting;

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const str = (v: unknown, max: number) => (typeof v === "string" && v.length > 0 && v.length <= max ? v : null);
  const elSessionId = str(body?.elSessionId, 200);
  const speakerLabel = str(body?.speakerLabel, 100);
  const typedName = validName(body?.displayName);
  const personIdIn = body?.personId ?? null;
  // "Inte samma person": this label only, back to unnamed (out of the entry it was merged into).
  const separate = body?.separate === true;
  // "Stämmer inte" on a voice (0087): no recognised voice names this entry's labels or lines again.
  const voiceOff = typeof body?.voiceOff === "boolean" ? body.voiceOff : null;
  if (!elSessionId || !speakerLabel) return fail("bad_request", 400);
  if (!separate && voiceOff === null && !personIdIn && !typedName) return fail("bad_name", 400);
  if (personIdIn !== null && (typeof personIdIn !== "string" || !isUuid(personIdIn))) return fail("bad_request", 400);

  const db = supabaseAdmin();
  const { data: session, error: se } = await db
    .from("el_sessions")
    .select("id, kind")
    .eq("id", elSessionId)
    .eq("meeting_id", meeting.id)
    .maybeSingle();
  if (se) throw new Error(`speakers: session: ${se.message}`);
  if (!session) return fail("session_not_in_meeting", 400);
  const { data: heard, error: he } = await db
    .from("segments")
    .select("segment_index")
    .eq("el_session_id", elSessionId)
    .eq("speaker", speakerLabel)
    .limit(1);
  if (he) throw new Error(`speakers: heard: ${he.message}`);
  if (!heard?.length) return fail("unknown_speaker", 400);

  if (separate) {
    const { data: rows, error: re } = await db
      .from("speaker_map")
      .select("el_session_id, speaker_label, display_name, person_id, merged_into_label")
      .eq("meeting_id", meeting.id)
      .eq("el_session_id", elSessionId);
    if (re) throw new Error(`speakers: map: ${re.message}`);
    const target = resolveSpeaker((rows ?? []) as SpeakerRow[], speakerLabel).label;
    const { error: ue } = await db.from("speaker_map").upsert(
      {
        meeting_id: meeting.id,
        el_session_id: elSessionId,
        speaker_label: target,
        // Unnamed again (the label itself): it shows as its own voice, to be named.
        display_name: target,
        person_id: null,
        needs_confirm: false,
        named_by: "human",
        // A manual decision (0084): no voice or name round names or merges it back; only a person naming it.
        split: true,
      },
      { onConflict: "meeting_id,el_session_id,speaker_label" },
    );
    if (ue) throw new Error(`speakers: separate: ${ue.message}`);
    return NextResponse.json(await loadSpeakerView(meeting), { headers: noStore });
  }

  if (voiceOff !== null) {
    // Every label of the entry (the same person in other sessions too), each keeping its own name.
    const view = await loadSpeakerView(meeting);
    const { data: rows, error: re } = await db
      .from("speaker_map")
      .select("el_session_id, speaker_label, display_name, person_id, merged_into_label")
      .eq("meeting_id", meeting.id);
    if (re) throw new Error(`speakers: map: ${re.message}`);
    const all = (rows ?? []) as SpeakerRow[];
    const target = resolveSpeaker(all.filter((r) => r.el_session_id === elSessionId), speakerLabel).label;
    const entry = view.speakers.find((sp) => speakerKeys(sp).some((k) => k.elSessionId === elSessionId && k.speakerLabel === target));
    const keys = entry ? speakerKeys(entry) : [{ elSessionId, speakerLabel: target }];
    for (const k of keys) {
      const has = all.some((r) => r.el_session_id === k.elSessionId && r.speaker_label === k.speakerLabel);
      if (!has && !voiceOff) continue; // nothing to turn back on
      const { error: ue } = has
        ? await db.from("speaker_map").update({ voice_off: voiceOff }).eq("meeting_id", meeting.id).eq("el_session_id", k.elSessionId).eq("speaker_label", k.speakerLabel)
        : await db
            .from("speaker_map")
            .upsert(
              { meeting_id: meeting.id, el_session_id: k.elSessionId, speaker_label: k.speakerLabel, display_name: k.speakerLabel, voice_off: true },
              { onConflict: "meeting_id,el_session_id,speaker_label" },
            );
      if (ue) throw new Error(`speakers: voice off: ${ue.message}`);
    }
    return NextResponse.json(await loadSpeakerView(meeting), { headers: noStore });
  }

  let personId: string | null = null;
  let displayName = typedName ?? "";
  if (personIdIn) {
    const { data: person, error } = await db
      .from("people")
      .select("id, name")
      .eq("id", personIdIn)
      .eq("org_id", meeting.org_id)
      .maybeSingle();
    if (error) throw new Error(`speakers: person: ${error.message}`);
    if (!person) return fail("unknown_person", 400);
    personId = person.id as string;
    displayName = person.name as string;
  } else if (session.kind !== "test") {
    const person = await ensurePerson(meeting.org_id, displayName);
    personId = person.id;
    displayName = person.name;
  }

  const { data: rows, error: re } = await db
    .from("speaker_map")
    .select("el_session_id, speaker_label, display_name, person_id, merged_into_label")
    .eq("meeting_id", meeting.id)
    .eq("el_session_id", elSessionId);
  if (re) throw new Error(`speakers: map: ${re.message}`);
  const target = resolveSpeaker((rows ?? []) as SpeakerRow[], speakerLabel).label;
  // Ruling 38: a Testmöte's voices are fictional: name them in the map only, never as people.
  if (session.kind === "test") personId = null;
  // One list for the whole meeting: the entry this label is part of may stand for the same person
  // in other sessions (after Pausa) too. A rename names every label of that entry, so it never
  // splits back into two people.
  const before = await loadSpeakerView(meeting);
  const entry = before.speakers.find((sp) => speakerKeys(sp).some((k) => k.elSessionId === elSessionId && k.speakerLabel === target));
  const keys = entry ? speakerKeys(entry) : [{ elSessionId, speakerLabel: target }];
  const { error: ue } = await db.from("speaker_map").upsert(
    keys.map((k) => ({
      meeting_id: meeting.id,
      el_session_id: k.elSessionId,
      speaker_label: k.speakerLabel,
      display_name: displayName,
      person_id: personId,
      needs_confirm: false,
      // A person named it (0081): beats a recognised voice and the name round.
      named_by: "human",
      split: false,
    })),
    { onConflict: "meeting_id,el_session_id,speaker_label" },
  );
  if (ue) throw new Error(`speakers: save: ${ue.message}`);
  return NextResponse.json(await loadSpeakerView(meeting), { headers: noStore });
}
