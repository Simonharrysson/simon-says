import type { ItemRole, NoteItemRow } from "@/lib/db/types";
import { isLegacyCheckin } from "./legacy-checkin";

// The running notes of a meeting without a Google Doc ("Ladda upp", 0074): on the live page they
// take the Doc card's place, so the room can follow along. Pure: from the stored rows (note_items,
// read as the viewer), the same rows and filters as the meeting page (lib/home/meeting.ts):
// nothing a human deleted, no empty lines, no server info rows, nothing under an old meeting's
// hidden Må-runda (./legacy-checkin).

export interface LiveNotes {
  /** "Just nu": what the meeting is on right now (the engine's `now` line), or null. */
  now: string | null;
  /**
   * "Hittills": the topics the meeting has been on before this one, oldest first: the engine's
   * earlier `now` lines (logged with each notes write), each once, never the current one.
   */
  earlier: string[];
  decisions: { id: string; text: string }[];
  /** Everything else worth keeping (the engine's `note` lines), in order. */
  points: { id: string; text: string }[];
  /** Närvarande, as written. */
  attendees: string[];
}

const clean = (s: string | null | undefined) => (s ?? "").normalize("NFC").replace(/^☐\s*/, "").replace(/\s+/g, " ").trim();

/**
 * The earlier topics from the `now` lines the notes writes logged (oldest first): each topic once
 * (its last time), without the current one and without any a person deleted (`deleted`), at most
 * `max` (the newest).
 */
export function earlierTopics(trail: (string | null | undefined)[], now: string | null, max = 6, deleted: (string | null | undefined)[] = []): string[] {
  const key = (s: string) => s.toLocaleLowerCase("sv").replace(/[.!…]+$/, "");
  // The trail is logged cut at 200 characters (tick.ts): compare the current topic the same way.
  const current = now ? key(clean(now).slice(0, 200)) : null;
  // Topics a person deleted from the notes never come back here (same cut as the trail).
  const gone = new Set(deleted.map((d) => key(clean(d).slice(0, 200))).filter(Boolean));
  const out: string[] = [];
  for (const raw of trail) {
    const t = clean(raw);
    if (!t) continue;
    const k = key(t);
    if (gone.has(k)) continue;
    const at = out.findIndex((x) => key(x) === k);
    if (at >= 0) out.splice(at, 1);
    out.push(t);
  }
  return out.filter((t) => key(t) !== current).slice(-max);
}

export function liveNotes(
  rows: Pick<NoteItemRow, "id" | "section" | "text" | "deleted_by_human" | "anchor" | "position">[],
  agendaRoles: Record<string, ItemRole> | null = null,
  /** The `now` lines of earlier notes writes, oldest first (meeting_events tick_ok `now`). */
  nowTrail: (string | null | undefined)[] = [],
): LiveNotes {
  const shown = rows
    .filter((r) => !r.deleted_by_human && clean(r.text) && !r.anchor?.startsWith("info.") && !isLegacyCheckin(agendaRoles, r.anchor))
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  const of = (section: NoteItemRow["section"]) => shown.filter((r) => r.section === section).map((r) => ({ id: r.id, text: clean(r.text) }));
  const now = of("now").at(-1)?.text ?? null;
  return {
    now,
    earlier: earlierTopics(
      nowTrail,
      now,
      6,
      rows.filter((r) => r.deleted_by_human && r.section === "now").map((r) => r.text),
    ),
    decisions: of("decision"),
    points: of("note"),
    attendees: of("attendees").map((a) => a.text),
  };
}

export const isEmptyNotes = (n: LiveNotes) => !n.now && !n.earlier?.length && !n.decisions.length && !n.points.length && !n.attendees.length;
