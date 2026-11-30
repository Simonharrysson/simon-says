/** What the ended screen of a Privat recording may say about the e-mailed summary. */
export type EndedSummaryHint = "sent" | "soon" | "late";

/** After this long without a sent summary, "om ungefär en minut" is no longer true. */
export const SUMMARY_SOON_MS = 5 * 60_000;

/**
 * `sent`: a summary event says it went out. `soon`: just ended, so it is on its way. `late`:
 * ended a while ago and nothing was sent (test, no mail, failed): promise nothing.
 */
export function endedSummaryHint(
  events: { detail?: { state?: unknown } | null }[],
  endedAt: string | null,
  now: number = Date.now(),
): EndedSummaryHint {
  if (events.some((e) => e.detail?.state === "sent")) return "sent";
  const ended = endedAt ? Date.parse(endedAt) : NaN;
  return Number.isFinite(ended) && now - ended > SUMMARY_SOON_MS ? "late" : "soon";
}
