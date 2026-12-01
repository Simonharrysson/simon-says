import { tailText } from "@/lib/format";
import type { ShownTurn } from "@/components/live/LiveTranscript";

// The live page's transcript strip (components/live/LiveTranscript.tsx): which one or two lines it
// shows. Pure, so the choice is tested without a browser.

/** One line of the strip: who and the newest words of what they said. */
export interface StripLine {
  key: string;
  who: string | null;
  named: boolean;
  text: string;
  /** The half-heard line, still growing. */
  partial: boolean;
}

/** Characters a strip line keeps (its newest ones); the line truncates at its width anyway. */
const STRIP_CHARS = 140;

/**
 * The strip's two lines: the newest finished turn and the half-heard line under it, or the last two
 * turns when nothing is half-heard. Pure, so the choice is tested without a browser.
 */
export function stripLines(turns: ShownTurn[], partial: string, max = 2): StripLine[] {
  const line = partial.trim();
  const keep = Math.max(0, line ? max - 1 : max);
  const fromTurns = turns.slice(turns.length - Math.min(keep, turns.length)).map((t) => ({
    key: t.key,
    who: t.who,
    named: t.named,
    text: tailText(t.text, STRIP_CHARS),
    partial: false,
  }));
  if (!line || max < 1) return fromTurns;
  // The partial keeps one stable key, so it grows in place instead of re-entering on each word.
  return [...fromTurns, { key: "partial", who: null, named: false, text: tailText(line, STRIP_CHARS), partial: true }];
}
