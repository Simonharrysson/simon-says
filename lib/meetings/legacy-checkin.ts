// LEGACY: the Må-runda (check-in round) was removed (2026-12). Nothing writes a "checkin" role or a
// `checkin_window` any more, but meetings started before the removal with Må-runda hiding on may
// still store both (agenda_roles, 0023's checkin_window). What was said under that item was
// promised private, so it stays hidden everywhere it was hidden before: rows and labels under a
// stored "checkin" item, and transcript lines inside a stored window. This file is the one place
// that knows about it. Pure, no imports: safe on any surface.

/** An old meeting's stored role says the item was a hidden Må-runda. */
export function isLegacyCheckinRole(role: unknown): boolean {
  return role === "checkin";
}

/** `anchor` is a hidden Må-runda item in an old meeting's stored `agenda_roles`. */
export function isLegacyCheckin(roles: Readonly<Record<string, unknown>> | null | undefined, anchor: string | null | undefined): boolean {
  return Boolean(anchor && roles && isLegacyCheckinRole(roles[anchor]));
}

/** The line v1 sent the notes engine in place of each hidden run (kept byte for byte). */
export const LEGACY_CHECKIN_PLACEHOLDER = "[Må-runda — utelämnad]";

/** v1's limits: an open window closed this long after its start… */
const MAX_MS = 20 * 60_000;
/** …and a window still searching for its start gave up at this meeting time. */
const SEARCH_MS = 30 * 60_000;

/**
 * The meeting-time span (ms from the meeting's start, end exclusive) an old meeting's stored
 * `checkin_window` hides, or null. A known start hides up to its end, or up to v1's cap when the
 * window was still open (the detector that closed it is gone). A window still searching for its
 * start when the removal shipped hides the whole span v1 could have masked (over-masking is the
 * safe side). Closed without a start: v1 hid nothing, neither does this.
 */
export function legacyCheckinSpan(window: unknown): { fromMs: number; toMs: number } | null {
  if (!window || typeof window !== "object") return null;
  const w = window as { startMs?: unknown; endMs?: unknown; closed?: unknown };
  const start = typeof w.startMs === "number" && Number.isFinite(w.startMs) ? w.startMs : null;
  const end = typeof w.endMs === "number" && Number.isFinite(w.endMs) ? w.endMs : null;
  if (start !== null) return { fromMs: start, toMs: end ?? start + MAX_MS };
  if (w.closed === true) return null;
  return { fromMs: 0, toMs: SEARCH_MS + MAX_MS };
}

/** A line starting at `ms` falls inside the hidden span (like 0069's transcript_moment_lines). */
export function inLegacyCheckinSpan(span: { fromMs: number; toMs: number } | null, ms: number): boolean {
  return span !== null && ms >= span.fromMs && ms < span.toMs;
}

/** v1's words for a Må-runda label (the old role synonyms), already normalised by normLabel. */
const CHECKIN_WORDS = ["må-runda", "måsrunda", "incheckning", "check-in", "hur mår"];

/**
 * An imported protocol's label (normalised by lib/agenda/scan's normLabel) names a Må-runda:
 * imported protocols carry no roles, so v1 hid their lines under such a label by its words. Kept,
 * so an import never shows what an own meeting's check-in would have hidden.
 */
export function isCheckinLabel(normalised: string): boolean {
  return CHECKIN_WORDS.some((w) => normalised.includes(w));
}
