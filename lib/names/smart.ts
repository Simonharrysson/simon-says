import "server-only";
import { parseMeetingEvent } from "@/lib/calendar/events";
import { resolveSpeaker, type SpeakerMapRow } from "@/lib/segments/resolve";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { addressedNames, findAddressed, findIntroductions, type CueSegment } from "./cues";
import { matchKnown } from "./extract";
import { ensurePerson } from "./people";
import { MAX_SPAN_MS } from "./round";
import { isFullName, validName } from "./validate";

// Smart names on the server (lib/names/cues.ts), every tick, free (no Claude, no voiceprints):
//   - a clear self-introduction names its label for certain (named_by 'intro'), at any point of
//     the meeting. It fills an unnamed label or replaces a name-round name; never a person's
//     naming (named_by 'human' or null), never a label a person split off;
//   - being addressed stores a SUGGESTION (speaker_map.suggested_name, 0098) for an unnamed label:
//     shown as "Magnus?" with "Stämmer"; never in the notes, Doc, transcript, Närvarande or Taltid
//     until a person confirms it (lib/voice/precedence.ts: isGuess). Only names from the candidate
//     set: the event's invitees, the org's (or Privat's) people, names confirmed in its earlier
//     meetings. A Testmöte has no candidates and never touches people (Ruling 38).
// Never throws: the names are a bonus, never a blocker for the tick (also before 0098 is applied).

type Row = SpeakerMapRow & {
  el_session_id: string;
  needs_confirm?: boolean;
  named_by?: string | null;
  split?: boolean;
  suggested_name?: string | null;
  suggested_person_id?: string | null;
};

const db = () => supabaseAdmin();
const norm = (s: string) => s.normalize("NFC").toLocaleLowerCase("sv").replace(/\s+/g, " ").trim();
/** Earlier meetings read for confirmed names (newest first). */
const EARLIER_MEETINGS = 40;

/** The suggestions of a meeting (0098), by `<session>::<label>`; empty before the migration or on error. */
export async function loadSuggestions(meetingId: string): Promise<Map<string, { name: string; personId: string | null }>> {
  const out = new Map<string, { name: string; personId: string | null }>();
  const { data, error } = await db()
    .from("speaker_map")
    .select("el_session_id, speaker_label, suggested_name, suggested_person_id")
    .eq("meeting_id", meetingId)
    .not("suggested_name", "is", null);
  if (error) return out; // 0098 not applied yet: no suggestions
  for (const r of (data ?? []) as { el_session_id: string; speaker_label: string; suggested_name: string; suggested_person_id: string | null }[]) {
    out.set(`${r.el_session_id}::${r.speaker_label}`, { name: r.suggested_name, personId: r.suggested_person_id });
  }
  return out;
}

/** Speaker rows with their suggestion (0098) attached. */
export function withSuggestions<R extends { el_session_id: string; speaker_label: string }>(
  rows: R[],
  suggestions: Map<string, { name: string; personId: string | null }>,
): (R & { suggested_name?: string | null; suggested_person_id?: string | null })[] {
  if (!suggestions.size) return rows;
  return rows.map((r) => {
    const s = suggestions.get(`${r.el_session_id}::${r.speaker_label}`);
    return s ? { ...r, suggested_name: s.name, suggested_person_id: s.personId } : r;
  });
}

export interface Candidate {
  name: string;
  personId: string | null;
}

/**
 * Who may be addressed in this meeting: the calendar event's invitees, the org's people (Privat:
 * its own), and names confirmed in its earlier meetings. Only this org's rows (the service role
 * reads everything: the org filter is the guard). Never a Testmöte's names, in or out.
 */
export async function loadCandidates(meeting: { id: string; org_id: string; is_test?: boolean }): Promise<Candidate[]> {
  if (meeting.is_test) return [];
  const [peopleRes, eventRes, earlierRes] = await Promise.all([
    db().from("people").select("id, name").eq("org_id", meeting.org_id),
    db().from("meetings").select("calendar_event").eq("id", meeting.id).eq("org_id", meeting.org_id).maybeSingle(),
    db()
      .from("meetings")
      .select("id")
      .eq("org_id", meeting.org_id)
      .eq("is_test", false)
      .neq("id", meeting.id)
      .order("started_at", { ascending: false })
      .limit(EARLIER_MEETINGS),
  ]);
  for (const [what, res] of Object.entries({ people: peopleRes, event: eventRes, earlier: earlierRes })) {
    if (res.error) throw new Error(`candidates: ${what}: ${res.error.message}`);
  }
  const people = (peopleRes.data ?? []) as { id: string; name: string }[];
  const out = new Map<string, Candidate>();
  const add = (name: string, personId: string | null) => {
    const v = validName(name);
    if (v && !out.has(norm(v))) out.set(norm(v), { name: v, personId });
  };
  // Invitees first (todo #14: people ids on the event), then everyone in the org.
  const invited = new Set(parseMeetingEvent((eventRes.data as { calendar_event?: unknown } | null)?.calendar_event)?.expected ?? []);
  for (const p of people) if (invited.has(p.id)) add(p.name, p.id);
  for (const p of people) add(p.name, p.id);
  const earlier = ((earlierRes.data ?? []) as { id: string }[]).map((m) => m.id);
  if (earlier.length) {
    const { data, error } = await db()
      .from("speaker_map")
      .select("display_name, speaker_label, person_id, needs_confirm, split, merged_into_label")
      .in("meeting_id", earlier)
      .eq("needs_confirm", false)
      .eq("split", false)
      .is("merged_into_label", null)
      .limit(2000);
    if (error) throw new Error(`candidates: earlier: ${error.message}`);
    for (const r of (data ?? []) as { display_name: string; speaker_label: string; person_id: string | null }[]) {
      if (r.display_name !== r.speaker_label) add(r.display_name, r.person_id);
    }
  }
  return [...out.values()];
}

/**
 * Apply self-introductions and addressed suggestions for a meeting's lines. True when something
 * was written (the caller reads speaker_map again). `candidates`: loadCandidates (tests pass their own).
 */
export async function applySmartNames(
  meeting: { id: string; org_id: string; is_test?: boolean },
  segments: CueSegment[],
  rows: Row[],
  opts: { candidates?: Candidate[] } = {},
): Promise<boolean> {
  try {
    const bySession = new Map<string, Row[]>();
    for (const r of rows) bySession.set(r.el_session_id, [...(bySession.get(r.el_session_id) ?? []), r]);
    const resolve = (sessionId: string, raw: string) => resolveSpeaker(bySession.get(sessionId) ?? [], raw).label;
    const rowOf = (sessionId: string, label: string) => (bySession.get(sessionId) ?? []).find((r) => r.speaker_label === label);
    const isNamed = (r: Row | undefined) => Boolean(r && r.display_name !== r.speaker_label);
    const lines = segments.filter((s) => s.speaker !== "unknown");
    if (!lines.length) return false;

    // Names a label of the session already has (confirmed or not): never given to another label.
    const named = new Map<string, string>();
    for (const r of rows) if (isNamed(r) && !r.merged_into_label) named.set(`${r.el_session_id}::${r.speaker_label}`, r.display_name);
    const takenElsewhere = (sessionId: string, label: string, name: string) =>
      [...named.entries()].some(([k, n]) => k.startsWith(`${sessionId}::`) && k !== `${sessionId}::${label}` && norm(n) === norm(name));

    // Read only when something was said that needs them (most ticks: nothing).
    const sure = findIntroductions(lines, resolve).filter((i) => i.sure);
    const mayAddress = lines.some((l) => addressedNames(l.text).length > 0);
    if (!sure.length && !mayAddress) return false;
    const sessionsRes = await db().from("el_sessions").select("id, kind, name_round_at").eq("meeting_id", meeting.id);
    if (sessionsRes.error) throw new Error(`sessions: ${sessionsRes.error.message}`);
    const sessions = new Map(((sessionsRes.data ?? []) as { id: string; kind: string | null; name_round_at: string | null }[]).map((x) => [x.id, x]));
    // A Testmöte (meeting or session) never reads or grows the förening's people (Ruling 38).
    const test = Boolean(meeting.is_test) || [...sessions.values()].some((x) => x.kind === "test");
    // The first minutes are the name round's (one Claude call, its own rules). A clear intro names
    // its label from a line the round never read: past its window, or heard after the round ran.
    // One the round already read and named the same: confirmed as an intro (certain).
    const firstMs = new Map<string, number>();
    for (const l of lines) firstMs.set(l.el_session_id, Math.min(firstMs.get(l.el_session_id) ?? Infinity, l.start_ms));
    const inWindow = sure.filter((i) => i.atMs - (firstMs.get(i.elSessionId) ?? 0) <= MAX_SPAN_MS && sessions.get(i.elSessionId)?.name_round_at);
    const heardAfterRound = new Set<string>();
    for (const sessionId of new Set(inWindow.map((i) => i.elSessionId))) {
      const at = sessions.get(sessionId)!.name_round_at!;
      const res = await db()
        .from("segments")
        .select("start_ms")
        .eq("el_session_id", sessionId)
        .in("start_ms", inWindow.filter((i) => i.elSessionId === sessionId).map((i) => i.atMs))
        .gt("created_at", at);
      if (res.error) throw new Error(`intro lines: ${res.error.message}`);
      for (const r of (res.data ?? []) as { start_ms: number }[]) heardAfterRound.add(`${sessionId}:${Number(r.start_ms)}`);
    }
    const unread = (i: (typeof sure)[number]) => i.atMs - (firstMs.get(i.elSessionId) ?? 0) > MAX_SPAN_MS || heardAfterRound.has(`${i.elSessionId}:${i.atMs}`);
    const candidates = test ? [] : (opts.candidates ?? (await loadCandidates(meeting)));
    const people = candidates.filter((c) => c.personId);
    let wrote = false;

    // 1. Clear self-introductions.
    for (const intro of sure) {
      const row = rowOf(intro.elSessionId, intro.speakerLabel);
      if (row?.split) continue; // "Inte samma person" was a person's decision
      if (isNamed(row) && row!.named_by !== "round") continue; // a person's naming wins; an intro stays
      if (isNamed(row) && norm(row!.display_name) === norm(intro.name)) {
        // The round heard the same and was sure: an intro now, over a recognised voice (70–84).
        // One the round was unsure of stays a guess: the same words are no proof against mishearing.
        if (row!.needs_confirm) continue;
        const res = await db()
          .from("speaker_map")
          .update({ named_by: "intro" })
          .eq("meeting_id", meeting.id)
          .eq("el_session_id", intro.elSessionId)
          .eq("speaker_label", intro.speakerLabel)
          .eq("named_by", "round")
          .eq("needs_confirm", false)
          .eq("split", false);
        if (res.error) throw new Error(`intro: ${res.error.message}`);
        wrote = true;
        continue;
      }
      if (!unread(intro)) continue; // the round read this line and decided otherwise (or will)
      if (takenElsewhere(intro.elSessionId, intro.speakerLabel, intro.name)) continue;
      // Ruling 36: link an exact existing person; add one only for a full name on a live meeting.
      // A near match ("Leila Naser" vs "Leila Nasser") is a guess: keep what was said, link nobody,
      // add nobody (as the round does); a person can confirm the spelling.
      const match = people.length ? matchKnown(intro.name, people.map((p) => p.name)) : { name: intro.name, exact: true };
      let personId = match.exact ? (people.find((p) => norm(p.name) === norm(match.name))?.personId ?? null) : null;
      const name = match.exact ? match.name : intro.name;
      const nearMatch = !match.exact || norm(match.name) !== norm(intro.name);
      if (!personId && !test && !nearMatch && isFullName(name)) {
        try {
          personId = (await ensurePerson(meeting.org_id, name)).id;
        } catch (e) {
          console.error(`smart names ${meeting.id}: add person: ${(e as Error).message}`.slice(0, 200));
        }
      }
      const values = { display_name: name, person_id: personId, needs_confirm: false, named_by: "intro" as const };
      if (row) {
        // Only while it is still unnamed or a name-round name (a person's naming meanwhile wins).
        const base = () =>
          db().from("speaker_map").update(values).eq("meeting_id", meeting.id).eq("el_session_id", intro.elSessionId).eq("speaker_label", intro.speakerLabel).eq("split", false);
        const res = isNamed(row) ? await base().eq("named_by", "round") : await base().eq("display_name", intro.speakerLabel);
        if (res.error) throw new Error(`intro: ${res.error.message}`);
      } else {
        const res = await db()
          .from("speaker_map")
          .upsert(
            { meeting_id: meeting.id, el_session_id: intro.elSessionId, speaker_label: intro.speakerLabel, ...values },
            { onConflict: "meeting_id,el_session_id,speaker_label", ignoreDuplicates: true },
          );
        if (res.error) throw new Error(`intro: ${res.error.message}`);
      }
      named.set(`${intro.elSessionId}::${intro.speakerLabel}`, name);
      wrote = true;
    }

    // 2. Being addressed: suggestions for unnamed labels only, from the candidates only.
    const open = (sessionId: string, label: string) => {
      const r = rowOf(sessionId, label);
      return !named.has(`${sessionId}::${label}`) && !r?.split && !r?.suggested_name;
    };
    for (const a of findAddressed(lines, candidates.map((c) => c.name), { resolve, named, open })) {
      const personId = test ? null : (candidates.find((c) => norm(c.name) === norm(a.name))?.personId ?? null);
      const values = { suggested_name: a.name, suggested_person_id: personId };
      const row = rowOf(a.elSessionId, a.speakerLabel);
      const res = row
        ? await db()
            .from("speaker_map")
            .update(values)
            .eq("meeting_id", meeting.id)
            .eq("el_session_id", a.elSessionId)
            .eq("speaker_label", a.speakerLabel)
            .eq("display_name", a.speakerLabel)
            .eq("split", false)
            .is("suggested_name", null)
        : await db()
            .from("speaker_map")
            .upsert(
              { meeting_id: meeting.id, el_session_id: a.elSessionId, speaker_label: a.speakerLabel, display_name: a.speakerLabel, ...values },
              { onConflict: "meeting_id,el_session_id,speaker_label", ignoreDuplicates: true },
            );
      if (res.error) throw new Error(`addressed: ${res.error.message}`);
      wrote = true;
    }
    return wrote;
  } catch (e) {
    console.error(`smart names ${meeting.id}: ${(e as Error).message}`.slice(0, 300));
    return false;
  }
}
