import type { ItemRole, NoteItemRow } from "@/lib/db/types";

// The running notes of a meeting without a Google Doc ("Ladda upp", 0072): on the live page they
// take the Doc card's place, so the room can follow along. Pure: from the stored rows (note_items,
// read as the viewer), the same rows and filters as the meeting page (lib/home/meeting.ts):
// nothing a human deleted, no empty lines, no Må-runda and no server info rows.

export interface LiveNotes {
  /** "Just nu": what the meeting is on right now (the engine's `now` line), or null. */
  now: string | null;
  decisions: { id: string; text: string }[];
  /** Everything else worth keeping (the engine's `note` lines), in order. */
  points: { id: string; text: string }[];
  /** Närvarande, as written. */
  attendees: string[];
}

const clean = (s: string | null | undefined) => (s ?? "").normalize("NFC").replace(/^☐\s*/, "").replace(/\s+/g, " ").trim();

export function liveNotes(rows: Pick<NoteItemRow, "id" | "section" | "text" | "deleted_by_human" | "anchor" | "position">[], agendaRoles: Record<string, ItemRole> | null = null): LiveNotes {
  const roles = agendaRoles ?? {};
  const shown = rows
    .filter((r) => !r.deleted_by_human && clean(r.text) && !(r.anchor && (roles[r.anchor] === "checkin" || r.anchor.startsWith("info."))))
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  const of = (section: NoteItemRow["section"]) => shown.filter((r) => r.section === section).map((r) => ({ id: r.id, text: clean(r.text) }));
  return {
    now: of("now").at(-1)?.text ?? null,
    decisions: of("decision"),
    points: of("note"),
    attendees: of("attendees").map((a) => a.text),
  };
}

export const isEmptyNotes = (n: LiveNotes) => !n.now && !n.decisions.length && !n.points.length && !n.attendees.length;
