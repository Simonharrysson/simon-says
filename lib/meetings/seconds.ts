// How long a meeting lasted, from one rule everywhere it is shown (the meeting page's I korthet,
// the Nästa möte card, the live page's ended screen): the wall-clock span from start to end, or the
// transcript's own length when that is longer. A real meeting's transcript always fits inside its
// span (segments.end_ms is meeting-relative), so it reads as before; a Testmöte plays a 10-minute
// transcript back in about 2.5 minutes, and must never say "2 min" next to "▶ 08:23".

/** Seconds the meeting lasted, or null while it has no end. Never negative. */
export function meetingSeconds(startedAt: string, endedAt: string | null | undefined, transcriptEndMs?: number | null): number | null {
  if (!endedAt) return null;
  const wall = (Date.parse(endedAt) - Date.parse(startedAt)) / 1000;
  const spoken = typeof transcriptEndMs === "number" && Number.isFinite(transcriptEndMs) ? transcriptEndMs / 1000 : 0;
  const s = Math.max(Number.isFinite(wall) ? wall : 0, spoken);
  return s > 0 ? s : 0;
}
