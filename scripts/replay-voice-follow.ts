/**
 * Konto → "Din röst", offline: the transcripts recorded by scripts/measure-voice-follow.ts --dump
 * (the real ElevenLabs messages, timed from the reader's first sound) replayed through
 * lib/voice/follow.ts as the page feeds it. So a change to the follow logic is measured on real
 * transcripts in a second, at no cost; the live script then confirms it in the page.
 *
 *   npx tsx scripts/replay-voice-follow.ts <dump dir> [-v]
 *
 * Per sentence change: the time from the reader starting the next sentence, from finishing this
 * one, and EARLY when it moved on before the reader finished (beyond the onset tolerance).
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import svAccount from "../lib/i18n/messages/sv/account.json";
import { followHeard, followMessage, heardText, initialFollow, makeScript, type Heard } from "../lib/voice/follow";
import type { Timeline } from "./voice-follow-scenarios";

const TOLERANCE_MS = 120;
const dir = process.argv[2];
const verbose = process.argv.includes("-v");
const script = makeScript((["s1", "s2", "s3", "s4"] as const).map((k) => svAccount.voice[k]));
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor((xs.length - 1) / 2)];

const byLabel = new Map<string, { fromStart: number[]; fromEnd: number[]; early: number; missed: number; runs: number }>();
for (const f of readdirSync(dir).filter((x) => x.endsWith(".json")).sort()) {
  const { label, timeline, events } = JSON.parse(readFileSync(join(dir, f), "utf8")) as { label: string; timeline: Timeline; events: [number, string][] };
  let st = initialFollow();
  let h: Heard = { committed: "", partial: "" };
  const moved: number[] = [];
  for (const [t, raw] of events) {
    const nh = followMessage(h, raw);
    if (!nh) continue;
    h = nh;
    const next = followHeard(st, script, heardText(h));
    while (moved.length < next.sentence) moved.push(t);
    st = next;
  }
  const agg = byLabel.get(label) ?? { fromStart: [], fromEnd: [], early: 0, missed: 0, runs: 0 };
  agg.runs++;
  const line: string[] = [];
  timeline.sentences.forEach((s, i) => {
    const at = moved[i];
    if (at === undefined) {
      agg.missed++;
      line.push(`s${i + 1} MISSED`);
      return;
    }
    const fromEnd = at - s.end;
    agg.fromEnd.push(fromEnd);
    if (fromEnd < -TOLERANCE_MS) agg.early++;
    const next = timeline.sentences[i + 1];
    if (next) agg.fromStart.push(at - next.start);
    line.push(`s${i + 1}→ ${next ? `+${at - Math.round(next.start)} start, ` : ""}${Math.round(fromEnd)} end${fromEnd < -TOLERANCE_MS ? " EARLY" : ""}`);
  });
  if (verbose) console.log(`${f}: ${line.join(" | ")}`);
  byLabel.set(label, agg);
}
const all = { fromStart: [] as number[], fromEnd: [] as number[], early: 0, missed: 0, runs: 0 };
for (const [label, a] of byLabel) {
  console.log(`${label} (${a.runs}): +${Math.round(median(a.fromStart))} median, +${Math.round(Math.max(...a.fromStart))} max from next start; ${Math.round(median(a.fromEnd))} / ${Math.round(Math.max(...a.fromEnd))} from end; EARLY ${a.early}, missed ${a.missed}; over 1 s from next start: ${a.fromStart.filter((x) => x > 1000).length} of ${a.fromStart.length}`);
  all.fromStart.push(...a.fromStart);
  all.fromEnd.push(...a.fromEnd);
  all.early += a.early;
  all.missed += a.missed;
  all.runs += a.runs;
}
console.log(`ALL (${all.runs}): +${Math.round(median(all.fromStart))} median, +${Math.round(Math.max(...all.fromStart))} max from next start; ${Math.round(median(all.fromEnd))} / ${Math.round(Math.max(...all.fromEnd))} from end; EARLY ${all.early}, missed ${all.missed}; over 1 s from next start: ${all.fromStart.filter((x) => x > 1000).length} of ${all.fromStart.length}`);
