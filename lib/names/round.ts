import "server-only";
import { recordClaudeUsage } from "@/lib/db/claude-usage";
import { logEvent } from "@/lib/db/events";
import { resolveSpeaker, type SpeakerMapRow } from "@/lib/segments/resolve";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { findIntroductions } from "./cues";
import { extractNames, NameRoundError, type ExtractedName, type NameSegment } from "./extract";
import { ensurePerson } from "./people";
import { parseMeetingEvent } from "@/lib/calendar/events";
import { isFullName, validName } from "./validate";

// The name round on the server (Task 11). Later in the meeting, clear self-introductions name
// labels every tick without Claude (lib/names/smart.ts); unclear ones found after the first
// minutes ride along in this same call as hints ("later lines"), never a call of their own.
// Runs once per ElevenLabs session: from the tick once
// the session has ~2 minutes of speech (or 2 minutes passed since it started), or when the page
// presses "Klar" (forced, also after the automatic one). It only fills labels nobody has named
// yet (resolved through merge aliases), never overwrites a person's choice, adds confidently
// heard new names to the org's people, and records the tokens. It never throws: a failure is
// a `name_round` event and the labels stay raw.

/** Speech span (session time) or wall-clock time after which a session's name round is due. */
export const NAME_ROUND_MS = 120_000;
/** Only the session's first minutes are read, and at most this much text. */
export const MAX_SPAN_MS = 5 * 60_000;
const MAX_CHARS = 12_000;
const MAX_SEGMENTS = 400;
/** A forced round ("Klar") does not start while another started less than this ago. */
export const FORCE_GAP_MS = 20_000;

export type ExtractFn = typeof extractNames;

export type NameRoundResult =
  | { status: "ok"; named: ExtractedName[] }
  | { status: "busy" }
  | { status: "failed"; error: string };

const db = () => supabaseAdmin();

function must<T>(what: string, res: { data: T; error: { message: string } | null }): T {
  if (res.error) throw new Error(`name round: ${what}: ${res.error.message}`);
  return res.data;
}

const norm = (s: string) => s.normalize("NFC").toLowerCase().replace(/\s+/g, " ").trim();

/** A label counts as named once its (resolved) row has a display name other than the label. */
export const isNamed = (row: Pick<SpeakerMapRow, "speaker_label" | "display_name"> | undefined) =>
  Boolean(row && row.display_name !== row.speaker_label);

export interface PendingRound {
  sessionId: string;
  /** Enough speech (or time) for the round; not due → the tick holds back the transcript. */
  due: boolean;
}

/** The meeting's sessions with speech whose name round has not run yet. */
export async function pendingNameRounds(meetingId: string, now: Date): Promise<PendingRound[]> {
  const sessions = must(
    "sessions",
    await db().from("el_sessions").select("id, started_at").eq("meeting_id", meetingId).is("name_round_at", null),
  ) as { id: string; started_at: string }[];
  const out: PendingRound[] = [];
  for (const s of sessions) {
    const edge = async (ascending: boolean) =>
      (
        must(
          "segment span",
          await db().from("segments").select("start_ms").eq("el_session_id", s.id).order("start_ms", { ascending }).limit(1),
        ) as { start_ms: number }[]
      )[0];
    const first = await edge(true);
    if (!first) continue;
    const last = await edge(false);
    const span = Number(last.start_ms) - Number(first.start_ms);
    const age = now.getTime() - new Date(s.started_at).getTime();
    out.push({ sessionId: s.id, due: span >= NAME_ROUND_MS || age >= NAME_ROUND_MS });
  }
  return out;
}

async function event(meetingId: string, detail: Record<string, unknown>): Promise<void> {
  try {
    await logEvent(meetingId, "name_round", detail);
  } catch (e) {
    console.error(`name round ${meetingId}: event: ${(e as Error).message}`);
  }
}

/** Lines after the first minutes that may be a self-introduction (at most this many) for Claude to judge. */
const MAX_LATER = 20;
const LATER_ROWS = 3000;

/**
 * After the first minutes: lines of open labels that MAY be a self-introduction (lib/names/cues.ts
 * hints; the clear ones are named every tick without Claude). Read only for the round's one call.
 */
async function laterHints(sessionId: string, afterMs: number, open: (raw: string) => boolean): Promise<NameSegment[]> {
  const res = await db()
    .from("segments")
    .select("el_session_id, speaker, text, start_ms")
    .eq("el_session_id", sessionId)
    .gt("start_ms", afterMs)
    .order("start_ms")
    .limit(LATER_ROWS);
  if (res.error) return []; // a bonus: the round runs without them
  const rows = (res.data ?? []) as NameSegment[];
  const hinted = new Set(
    findIntroductions(rows.map((r) => ({ ...r, start_ms: Number(r.start_ms) })))
      .filter((h) => !h.sure)
      .map((h) => `${h.speakerLabel}:${h.atMs}`),
  );
  return rows
    .map((r) => ({ ...r, start_ms: Number(r.start_ms) }))
    .filter((r) => hinted.has(`${r.speaker}:${r.start_ms}`) && open(r.speaker))
    .slice(0, MAX_LATER)
    .map((r) => ({ ...r, text: r.text.slice(0, 400) }));
}

/** The first minutes of one session's speech, capped in length. */
async function roundSegments(sessionId: string): Promise<NameSegment[]> {
  const rows = must(
    "segments",
    await db()
      .from("segments")
      .select("el_session_id, speaker, text, start_ms")
      .eq("el_session_id", sessionId)
      .order("start_ms")
      .order("segment_index")
      .order("run_index")
      .limit(MAX_SEGMENTS),
  ) as NameSegment[];
  const out: NameSegment[] = [];
  let chars = 0;
  const start = rows.length ? Number(rows[0].start_ms) : 0;
  for (const r of rows) {
    const at = Number(r.start_ms);
    if (at - start > MAX_SPAN_MS) break;
    if (chars + r.text.length > MAX_CHARS) {
      // A first segment over the cap is cut rather than leaving nothing to read.
      if (out.length === 0) out.push({ ...r, text: r.text.slice(0, MAX_CHARS), start_ms: at });
      break;
    }
    chars += r.text.length;
    out.push({ ...r, start_ms: at });
  }
  return out;
}

/**
 * One name round for `sessionId`. Claimed first (el_sessions.name_round_at): a normal round
 * only if none ran; `force` ("Klar") unless one started < FORCE_GAP_MS ago. `busy`: not run.
 */
export async function runNameRound(
  meeting: { id: string; org_id: string },
  sessionId: string,
  opts: { force?: boolean; timeoutMs?: number; extract?: ExtractFn; now?: Date } = {},
): Promise<NameRoundResult> {
  const now = opts.now ?? new Date();
  const started = Date.now();
  try {
    // Two single-condition updates (each atomic): never run → claim; forced and the last one
    // started long enough ago → claim.
    const claim = () => db().from("el_sessions").update({ name_round_at: now.toISOString() }).eq("id", sessionId).eq("meeting_id", meeting.id);
    let claimed = must("claim", await claim().is("name_round_at", null).select("id")) as unknown[];
    if (!claimed.length && opts.force) {
      const before = new Date(now.getTime() - FORCE_GAP_MS).toISOString();
      claimed = must("claim", await claim().lt("name_round_at", before).select("id")) as unknown[];
    }
    if (!claimed.length) return { status: "busy" };

    const [segments, rowsRes, peopleRes, sessionRes, calendarRes] = await Promise.all([
      roundSegments(sessionId),
      db()
        .from("speaker_map")
        .select("speaker_label, display_name, person_id, merged_into_label, split")
        .eq("meeting_id", meeting.id)
        .eq("el_session_id", sessionId),
      db().from("people").select("id, name").eq("org_id", meeting.org_id),
      db().from("el_sessions").select("kind").eq("id", sessionId).maybeSingle(),
      // 0046, on its own: a database without the column only loses the hint.
      db().from("meetings").select("calendar_event").eq("id", meeting.id).maybeSingle(),
    ]);
    const rows = must("speakers", rowsRes) as (SpeakerMapRow & { split?: boolean })[];
    // A Testmöte session (kind 'test') never reads or grows the förening's people list: its
    // fictional names must not become (or match) real people.
    const live = (must("session", sessionRes) as { kind: string } | null)?.kind !== "test";
    const people = live ? (must("people", peopleRes) as { id: string; name: string }[]) : [];
    const byLabel = new Map(rows.map((r) => [r.speaker_label, r]));

    // Resolved labels nobody has named yet; names already taken in this session.
    const open = new Set<string>();
    for (const raw of new Set(segments.map((s) => s.speaker))) {
      const target = resolveSpeaker(rows, raw).label;
      // "Inte samma person" (0084) was a person's decision: the round leaves that label alone.
      if (!isNamed(byLabel.get(target)) && !byLabel.get(target)?.split) open.add(target);
    }
    // Later lines that may be a self-introduction, of labels nobody has named (a late joiner too).
    const unnamed = (raw: string) => {
      const target = resolveSpeaker(rows, raw).label;
      return !isNamed(byLabel.get(target)) && !byLabel.get(target)?.split;
    };
    const lastMs = segments.length ? segments[segments.length - 1].start_ms : 0;
    const later = await laterHints(sessionId, lastMs, unnamed);
    for (const l of later) open.add(resolveSpeaker(rows, l.speaker).label);
    const taken = new Set(rows.filter((r) => isNamed(r) && !r.merged_into_label).map((r) => norm(r.display_name)));
    if (open.size === 0) {
      await event(meeting.id, { sessionId, ok: true, named: 0, skipped: "all named", forced: Boolean(opts.force) });
      return { status: "ok", named: [] };
    }

    let found: ExtractedName[];
    try {
      // The calendar invitation's people (todo #14) as a hint; never for a Testmöte (people is empty).
      const invited = new Set(parseMeetingEvent((calendarRes?.data as { calendar_event?: unknown } | null)?.calendar_event)?.expected ?? []);
      found = await (opts.extract ?? extractNames)(segments, people.map((p) => p.name), {
        expected: people.filter((p) => invited.has(p.id)).map((p) => p.name),
        ...(later.length ? { later } : {}),
        timeoutMs: opts.timeoutMs,
        onUsage: (u) => recordClaudeUsage(meeting.org_id, u),
      });
    } catch (e) {
      const error = e instanceof NameRoundError ? e.message : `${(e as Error).name}: ${(e as Error).message}`.slice(0, 300);
      console.error(`name round ${meeting.id}: ${error}`);
      await event(meeting.id, { sessionId, ok: false, error, ms: Date.now() - started, forced: Boolean(opts.force) });
      return { status: "failed", error };
    }

    // Results per resolved label; a merged pair named differently, or a name another label
    // already has, needs confirming.
    const results = new Map<string, ExtractedName>();
    for (const f of found) {
      if (f.elSessionId !== sessionId) continue;
      const target = resolveSpeaker(rows, f.speakerLabel).label;
      if (!open.has(target)) continue;
      const name = validName(f.name);
      if (!name) continue;
      const prior = results.get(target);
      if (prior) {
        if (norm(prior.name) !== norm(name)) prior.needsConfirm = true;
        continue;
      }
      results.set(target, { elSessionId: sessionId, speakerLabel: target, name, needsConfirm: f.needsConfirm || taken.has(norm(name)) });
    }

    const named: ExtractedName[] = [];
    for (const r of results.values()) {
      // Ruling 36: link an exact existing person; add one only for a confident new FULL name on
      // a live session. Anything else is written to speaker_map only; the starter's
      // confirmation (PATCH) adds the person.
      let personId = people.find((p) => norm(p.name) === norm(r.name))?.id ?? null;
      if (!personId && live && !r.needsConfirm && isFullName(r.name)) {
        try {
          const person = await ensurePerson(meeting.org_id, r.name);
          personId = person.id;
          people.push(person);
        } catch (e) {
          console.error(`name round ${meeting.id}: add person: ${(e as Error).message}`);
        }
      }
      // named_by (0081): a voice match beats the name round, never a person's own naming.
      const values = { display_name: r.name, person_id: personId, needs_confirm: r.needsConfirm, named_by: "round" as const };
      const existing = byLabel.get(r.speakerLabel);
      if (existing) {
        // Only while still unnamed: a name someone picked in the meantime wins.
        must(
          "update speaker",
          await db()
            .from("speaker_map")
            .update(values)
            .eq("meeting_id", meeting.id)
            .eq("el_session_id", sessionId)
            .eq("speaker_label", r.speakerLabel)
            .eq("display_name", r.speakerLabel)
            .eq("split", false),
        );
      } else {
        must(
          "insert speaker",
          await db()
            .from("speaker_map")
            .upsert(
              { meeting_id: meeting.id, el_session_id: sessionId, speaker_label: r.speakerLabel, ...values },
              { onConflict: "meeting_id,el_session_id,speaker_label", ignoreDuplicates: true },
            ),
        );
      }
      named.push(r);
    }
    await event(meeting.id, {
      sessionId,
      ok: true,
      labels: open.size,
      named: named.length,
      unsure: named.filter((n) => n.needsConfirm).length,
      ms: Date.now() - started,
      forced: Boolean(opts.force),
    });
    return { status: "ok", named };
  } catch (e) {
    const error = `${(e as Error).name}: ${(e as Error).message}`.slice(0, 300);
    console.error(`name round ${meeting.id}: ${error}`);
    await event(meeting.id, { sessionId, ok: false, error });
    return { status: "failed", error };
  }
}
