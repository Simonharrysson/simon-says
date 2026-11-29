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

/** `bytes=a-b`, `bytes=a-` or `bytes=-n` → [start, end] inclusive; null without a header. */
export function byteRange(header: string | null, size: number): [number, number] | null | "invalid" {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === "" && m[2] === "")) return "invalid";
  let start: number;
  let end: number;
  if (m[1] === "") {
    start = Math.max(0, size - Number(m[2]));
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start > end || start >= size) return "invalid";
  return [start, end];
}
