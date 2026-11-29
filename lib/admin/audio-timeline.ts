// The admin audio player's timeline (components/admin/MeetingAudioView.tsx): which part holds a
// moment, and which transcript line is being heard. Wall-clock ms; pure, so it is tested.

/** The index of the part that holds `at`, or -1 when no part does (a pause, before or after). */
export function chunkAt(chunks: readonly { startedAt: string; durationMs: number }[], at: number): number {
  for (let i = 0; i < chunks.length; i++) {
    const start = Date.parse(chunks[i].startedAt);
    if (at >= start && at < start + chunks[i].durationMs) return i;
  }
  return -1;
}

/** The last line that started at or before `at`, or -1 before the first. Lines sorted by time. */
export function lineAt(lines: readonly { at: string }[], at: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (Date.parse(lines[mid].at) <= at) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}
