// "Spara i Google Docs" (0094): the export's state as the meeting page and "Försök igen" see it. Pure.

/** A claim older than this is an attempt that died mid-write (0094 claim_google_export takes it again). */
export const STALE_EXPORT_MS = 10 * 60_000;

/** The export as the page and "Försök igen" see it: a stale `pending` is a failed one. Pure. */
export function exportState(
  m: { google_export_status?: string | null; google_export_at?: string | null },
  now: Date = new Date(),
): "done" | "failed" | "pending" | null {
  const s = m.google_export_status ?? null;
  if (s === "pending") {
    const at = m.google_export_at ? Date.parse(m.google_export_at) : NaN;
    return Number.isFinite(at) && now.getTime() - at > STALE_EXPORT_MS ? "failed" : "pending";
  }
  return s === "done" || s === "failed" ? s : null;
}
