import "server-only";
import { parseMeetingEvent } from "@/lib/calendar/events";
import { resolveSpeaker, type SpeakerMapRow } from "@/lib/segments/resolve";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { addressedNames, findAddressed, findIntroductions, type CueSegment, type Intro } from "./cues";
import { MAX_SPAN_MS } from "./round";
import { validName } from "./validate";
import { VOICE_MODEL } from "@/lib/voice/score";

// Smart names on the server (lib/names/cues.ts), every tick, free (no Claude, no voiceprints).
//
// A clear self-introduction ("Hej, jag heter Miguel": a greeting, then the name) is CERTAIN only
// when both hold (anything less is a suggestion, "Miguel?"):
//   (a) the name is a candidate exactly: its full name, or a first name only one candidate has;
//   (b) that person has no voice profile (who HAS one, read on its own, never from voice_turns), or
//       the voice read covered that line and matched them (≥ 70). Re-checked every tick: promoted
//       when the voice arrives, demoted to a suggestion when it no longer holds.
// So nobody becomes someone else by saying "Hej, jag heter <a colleague>". A certain intro is
// stored with named_by 'round' and name_source 'intro' (0098): an older app reads it as a name-round
// name. It fills an unnamed label or replaces an UNSURE name-round guess; a label that already has
// a different confident name only gets a suggestion. Never a person's naming, never a split label,
// never a new person (people are added by a person, never by what someone said).
//
// Being addressed stores a SUGGESTION (speaker_map.suggested_name) for an unnamed label. Only
// candidate names. Suggestions never reach the notes, Doc, transcript names, Närvarande or Taltid
// until a person confirms them (lib/voice/precedence.ts: isGuess).
//
// Candidates: the event's invitees and the org's (Privat: its own) people rows, plus names a PERSON
// gave in its earlier non-private, non-group meetings (never a round or intro name: those could be
// someone's own claim). A Testmöte has none and never touches people (Ruling 38).
// Never throws: the names are a bonus, never a blocker for the tick (also before 0098 is applied).

type Row = SpeakerMapRow & {
  el_session_id: string;
  needs_confirm?: boolean;
  named_by?: string | null;
  split?: boolean;
  suggested_name?: string | null;
  suggested_person_id?: string | null;
};

/** A line's recognised voice (lib/voice/lines.ts), as far as the checks need it. */
export interface SmartVoices {
  /** `<el_session_id>:<segment_index>:<run_index>` → the line's voice (only lines the voice read covered and matched). */
  lines: Map<string, { personId: string | null; name?: string; level: string; confidence?: number }>;
}

/**
 * Who HAS a voice profile among the people this meeting is matched against (voice_candidates_for, current model: the
 * org's members with a profile; Privat: the person recording), read on its own, never from the
 * meeting's voice_turns: with no turns yet (Röster off, nobody matched yet, the voice job lagging)
 * an enrolled person must still not be claimable. `unknown`: it could not be read: everyone counts
 * as enrolled (no certain intro at all).
 */
export interface Enrolled {
  personIds: Set<string>;
  /** Their names (normalised): a candidate without a person id is matched by name. */
  names: Set<string>;
  unknown?: boolean;
}

export async function loadEnrolled(meetingId: string): Promise<Enrolled> {
  const closed: Enrolled = { personIds: new Set(), names: new Set(), unknown: true };
  const { data: cands, error } = await db().rpc("voice_candidates_for", { p_meeting_id: meetingId, p_model: VOICE_MODEL }).select("user_id");
  if (error) {
    console.error(`smart names ${meetingId}: enrolled: ${error.message}`.slice(0, 200));
    return closed;
  }
  const ids = [...new Set(((cands ?? []) as { user_id: string }[]).map((c) => c.user_id))];
  if (!ids.length) return { personIds: new Set(), names: new Set() };
  const { data: names, error: ne } = await db().rpc("voice_names", { p_meeting_id: meetingId, p_user_ids: ids });
  if (ne) {
    console.error(`smart names ${meetingId}: enrolled names: ${ne.message}`.slice(0, 200));
    return closed;
  }
  const out: Enrolled = { personIds: new Set(), names: new Set() };
  for (const n of (names ?? []) as { user_id: string; name: string | null; person_id: string | null }[]) {
    if (n.person_id) out.personIds.add(n.person_id);
    if (n.name?.trim()) out.names.add(n.name.normalize("NFC").toLocaleLowerCase("sv").replace(/\s+/g, " ").trim());
  }
  // A profile whose name could not be read: nobody can be told apart from them.
  if ((names ?? []).length < ids.length) out.unknown = true;
  return out;
}

const db = () => supabaseAdmin();
const norm = (s: string) => s.normalize("NFC").toLocaleLowerCase("sv").replace(/\s+/g, " ").trim();
/** Earlier meetings read for confirmed names (newest first). */
const EARLIER_MEETINGS = 40;
/** A line's own voice at least this sure lets an enrolled person introduce themselves. */
export const INTRO_VOICE_MIN = 70;

export interface SmartColumns {
  suggestion?: { name: string; personId: string | null };
  /** named_by 'round' + name_source 'intro': a certain self-introduction. */
  intro?: boolean;
}

/** The 0098 columns of a meeting's rows, by `<session>::<label>`; empty before the migration or on error. */
export async function loadSuggestions(meetingId: string): Promise<Map<string, SmartColumns>> {
  const out = new Map<string, SmartColumns>();
  const { data, error } = await db()
    .from("speaker_map")
    .select("el_session_id, speaker_label, suggested_name, suggested_person_id, name_source")
    .eq("meeting_id", meetingId)
    .or("suggested_name.not.is.null,name_source.not.is.null");
  if (error) return out; // 0098 not applied yet: nothing to add
  for (const r of (data ?? []) as { el_session_id: string; speaker_label: string; suggested_name: string | null; suggested_person_id: string | null; name_source: string | null }[]) {
    out.set(`${r.el_session_id}::${r.speaker_label}`, {
      ...(r.suggested_name ? { suggestion: { name: r.suggested_name, personId: r.suggested_person_id } } : {}),
      ...(r.name_source === "intro" ? { intro: true } : {}),
    });
  }
  return out;
}

/** Speaker rows with their 0098 columns applied: a suggestion attached; a stored intro read as one. */
export function withSuggestions<R extends { el_session_id: string; speaker_label: string; named_by?: string | null }>(
  rows: R[],
  cols: Map<string, SmartColumns>,
): (R & { suggested_name?: string | null; suggested_person_id?: string | null })[] {
  if (!cols.size) return rows;
  return rows.map((r) => {
    const c = cols.get(`${r.el_session_id}::${r.speaker_label}`);
    if (!c) return r;
    return {
      ...r,
      ...(c.suggestion ? { suggested_name: c.suggestion.name, suggested_person_id: c.suggestion.personId } : {}),
      // Only while the row is still the intro's (a person's naming sets named_by 'human').
      ...(c.intro && r.named_by === "round" ? { named_by: "intro" as R["named_by"] } : {}),
    };
  });
}

export interface Candidate {
  name: string;
  personId: string | null;
}

/**
 * Who may be named in this meeting: the calendar event's invitees, the org's people rows (Privat:
 * its own), and names a person gave in its earlier meetings that everyone in the org could see (not
 * private, not a group's; Privat: the same context). Only this org's rows (the service role reads
 * everything: the org filter is the guard). Never a Testmöte's names, in or out.
 */
export async function loadCandidates(meeting: { id: string; org_id: string; is_test?: boolean }): Promise<Candidate[]> {
  if (meeting.is_test) return [];
  const [peopleRes, selfRes] = await Promise.all([
    db().from("people").select("id, name").eq("org_id", meeting.org_id),
    db().from("meetings").select("calendar_event, context_id").eq("id", meeting.id).eq("org_id", meeting.org_id).maybeSingle(),
  ]);
  for (const [what, res] of Object.entries({ people: peopleRes, meeting: selfRes })) {
    if (res.error) throw new Error(`candidates: ${what}: ${res.error.message}`);
  }
  const self = selfRes.data as { calendar_event?: unknown; context_id?: string | null } | null;
  let earlierQ = db()
    .from("meetings")
    .select("id")
    .eq("org_id", meeting.org_id)
    .eq("is_test", false)
    .eq("private", false)
    .is("group_id", null)
    .neq("id", meeting.id);
  if (self?.context_id) earlierQ = earlierQ.eq("context_id", self.context_id);
  const earlierRes = await earlierQ.order("started_at", { ascending: false }).limit(EARLIER_MEETINGS);
  if (earlierRes.error) throw new Error(`candidates: earlier: ${earlierRes.error.message}`);

  const people = (peopleRes.data ?? []) as { id: string; name: string }[];
  const out = new Map<string, Candidate>();
  const add = (name: string, personId: string | null) => {
    const v = validName(name);
    if (v && !out.has(norm(v))) out.set(norm(v), { name: v, personId });
  };
  // Invitees first (todo #14: people ids on the event), then everyone in the org.
  const invited = new Set(parseMeetingEvent(self?.calendar_event)?.expected ?? []);
  for (const p of people) if (invited.has(p.id)) add(p.name, p.id);
  for (const p of people) add(p.name, p.id);
  const earlier = ((earlierRes.data ?? []) as { id: string }[]).map((m) => m.id);
  if (earlier.length) {
    const { data, error } = await db()
      .from("speaker_map")
      .select("display_name, speaker_label, person_id")
      .in("meeting_id", earlier)
      .eq("named_by", "human")
      .eq("needs_confirm", false)
      .eq("split", false)
      .is("merged_into_label", null)
      .limit(2000);
    if (error) throw new Error(`candidates: earlier names: ${error.message}`);
    for (const r of (data ?? []) as { display_name: string; speaker_label: string; person_id: string | null }[]) {
      if (r.display_name !== r.speaker_label) add(r.display_name, r.person_id);
    }
  }
  return [...out.values()];
}

/** (a): the candidate a heard name means exactly: its full name, or a first name only one has. */
export function exactCandidate(heard: string, candidates: Candidate[]): Candidate | null {
  const h = norm(heard);
  const full = candidates.find((c) => norm(c.name) === h);
  if (full) return full;
  if (h.includes(" ")) return null;
  const byFirst = candidates.filter((c) => norm(c.name).split(" ")[0] === h);
  return byFirst.length === 1 ? byFirst[0] : null;
}

/**
 * (b): nobody can claim an enrolled person's name unless the voice read has covered that very line
 * and matched THAT person (≥ INTRO_VOICE_MIN). Not covered yet (no turns, Röster off, the job
 * lagging) is not a match: the intro stays a suggestion until it is.
 */
export function voiceAllows(c: Candidate, line: CueSegment | undefined, voices: SmartVoices, enrolled: Enrolled): boolean {
  const isEnrolled = enrolled.unknown || (c.personId !== null && enrolled.personIds.has(c.personId)) || enrolled.names.has(norm(c.name));
  if (!isEnrolled) return true;
  if (!line || line.segment_index === undefined) return false;
  const v = voices.lines.get(`${line.el_session_id}:${line.segment_index}:${line.run_index ?? 0}`);
  if (!v || v.level !== "match" || (v.confidence ?? 0) < INTRO_VOICE_MIN) return false;
  return c.personId && v.personId ? v.personId === c.personId : Boolean(v.name && norm(v.name) === norm(c.name));
}

/**
 * Apply self-introductions and addressed suggestions for a meeting's lines. True when something
 * was written (the caller reads speaker_map again). `candidates`: loadCandidates (tests pass their own).
 */
export async function applySmartNames(
  meeting: { id: string; org_id: string; is_test?: boolean },
  segments: CueSegment[],
  rows: Row[],
  opts: { candidates?: Candidate[]; voices?: SmartVoices; enrolled?: Enrolled } = {},
): Promise<boolean> {
  try {
    const voices = opts.voices ?? { lines: new Map() };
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
    // A Testmöte (meeting or session) never reads the förening's people (Ruling 38).
    const test = Boolean(meeting.is_test) || [...sessions.values()].some((x) => x.kind === "test");

    // The first minutes are the name round's (one Claude call, its own rules). An intro acts on a
    // line the round never read: past its window, or heard after the round ran.
    const firstMs = new Map<string, number>();
    for (const l of lines) firstMs.set(l.el_session_id, Math.min(firstMs.get(l.el_session_id) ?? Infinity, l.start_ms));
    const inWindow = sure.filter((i) => i.atMs - (firstMs.get(i.elSessionId) ?? 0) <= MAX_SPAN_MS && sessions.get(i.elSessionId)?.name_round_at);
    const heardAfterRound = new Set<string>();
    for (const sessionId of new Set(inWindow.map((i) => i.elSessionId))) {
      const res = await db()
        .from("segments")
        .select("start_ms")
        .eq("el_session_id", sessionId)
        .in("start_ms", inWindow.filter((i) => i.elSessionId === sessionId).map((i) => i.atMs))
        .gt("created_at", sessions.get(sessionId)!.name_round_at!);
      if (res.error) throw new Error(`intro lines: ${res.error.message}`);
      for (const r of (res.data ?? []) as { start_ms: number }[]) heardAfterRound.add(`${sessionId}:${Number(r.start_ms)}`);
    }
    const unread = (i: Intro) => i.atMs - (firstMs.get(i.elSessionId) ?? 0) > MAX_SPAN_MS || heardAfterRound.has(`${i.elSessionId}:${i.atMs}`);
    const candidates = test ? [] : (opts.candidates ?? (await loadCandidates(meeting)));
    const enrolled = sure.length ? (opts.enrolled ?? (await loadEnrolled(meeting.id))) : { personIds: new Set<string>(), names: new Set<string>() };
    let wrote = false;

    /** A suggestion for a label that has none yet ("Anna?"); never on a split label. */
    const suggest = async (sessionId: string, label: string, name: string, personId: string | null) => {
      const row = rowOf(sessionId, label);
      if (row?.split || row?.suggested_name) return;
      const res = row
        ? await db()
            .from("speaker_map")
            .update({ suggested_name: name, suggested_person_id: personId })
            .eq("meeting_id", meeting.id)
            .eq("el_session_id", sessionId)
            .eq("speaker_label", label)
            .eq("split", false)
            .is("suggested_name", null)
        : await db()
            .from("speaker_map")
            .upsert(
              { meeting_id: meeting.id, el_session_id: sessionId, speaker_label: label, display_name: label, suggested_name: name, suggested_person_id: personId },
              { onConflict: "meeting_id,el_session_id,speaker_label", ignoreDuplicates: true },
            );
      if (res.error) throw new Error(`suggest: ${res.error.message}`);
      if (row) row.suggested_name = name;
      wrote = true;
    };

    // 1. Clear self-introductions.
    for (const intro of sure) {
      const row = rowOf(intro.elSessionId, intro.speakerLabel);
      if (row?.split) continue; // "Inte samma person" was a person's decision
      if (isNamed(row) && row!.named_by !== "round" && row!.named_by !== "intro") continue; // a person's naming wins
      const cand = exactCandidate(intro.name, candidates);
      const certain = Boolean(cand && voiceAllows(cand, intro.line, voices, enrolled));
      const name = cand?.name ?? intro.name;
      const personId = cand?.personId ?? null;

      if (isNamed(row)) {
        const same = norm(row!.display_name) === norm(name);
        if (same && row!.named_by === "intro") {
          // A stored intro is checked again every tick (voice data arrives late): no longer certain
          // (e.g. the voice read now covers the line and it is not that enrolled person) → back to a
          // suggestion ("Anna?"), the label unnamed.
          if (certain) continue;
          const res = await db()
            .from("speaker_map")
            .update({ display_name: intro.speakerLabel, person_id: null, named_by: null, name_source: null, needs_confirm: false, suggested_name: name, suggested_person_id: personId })
            .eq("meeting_id", meeting.id)
            .eq("el_session_id", intro.elSessionId)
            .eq("speaker_label", intro.speakerLabel)
            .eq("named_by", "round")
            .eq("name_source", "intro");
          if (res.error) throw new Error(`intro demote: ${res.error.message}`);
          named.delete(`${intro.elSessionId}::${intro.speakerLabel}`);
          wrote = true;
          continue;
        }
        if (same) {
          // The round heard the same and was sure, and the checks pass: now a certain intro.
          if (!certain || row!.needs_confirm) continue;
          const res = await db()
            .from("speaker_map")
            .update({ name_source: "intro" })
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
        // A different name: replaces only an UNSURE round guess, and only when certain and unread.
        // A confident name (round or intro) is never overwritten: the intro is a suggestion.
        if (!(certain && row!.needs_confirm && row!.named_by === "round" && unread(intro) && !takenElsewhere(intro.elSessionId, intro.speakerLabel, name))) {
          await suggest(intro.elSessionId, intro.speakerLabel, name, personId);
          continue;
        }
      } else {
        if (!unread(intro)) continue; // the round read this line (or will)
        if (takenElsewhere(intro.elSessionId, intro.speakerLabel, name)) continue;
        if (!certain) {
          await suggest(intro.elSessionId, intro.speakerLabel, name, personId);
          continue;
        }
      }

      // Certain: stored as a round name (an older app reads it so) marked as an intro.
      // A suggestion stored while the voice lagged is promoted (and cleared).
      const values = { display_name: name, person_id: personId, needs_confirm: false, named_by: "round" as const, name_source: "intro", suggested_name: null, suggested_person_id: null };
      if (row) {
        const base = () =>
          db().from("speaker_map").update(values).eq("meeting_id", meeting.id).eq("el_session_id", intro.elSessionId).eq("speaker_label", intro.speakerLabel).eq("split", false);
        const res = isNamed(row) ? await base().eq("named_by", "round").eq("needs_confirm", true) : await base().eq("display_name", intro.speakerLabel);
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
      const personId = candidates.find((c) => norm(c.name) === norm(a.name))?.personId ?? null;
      const row = rowOf(a.elSessionId, a.speakerLabel);
      if (row && isNamed(row)) continue;
      await suggest(a.elSessionId, a.speakerLabel, a.name, personId);
    }
    return wrote;
  } catch (e) {
    console.error(`smart names ${meeting.id}: ${(e as Error).message}`.slice(0, 300));
    return false;
  }
}
