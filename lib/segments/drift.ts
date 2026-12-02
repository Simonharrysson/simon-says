// Drift guard (0088): which transcript lines drifted into a language nobody spoke, the language to
// re-hear them in, and which re-heard words belong to the line. Pure: unit-tested in drift.test.ts.
//
// Realtime transcription runs on "auto" (multilang), so a meeting may switch between Swedish and
// English mid-sentence. Now and then it hears a line in another language entirely: Swedish as
// Norwegian, a burst in Devanagari or Chinese. Such a line is re-heard from the saved audio with the
// meeting's dominant language forced. The meeting itself is never locked to a language.

/** Languages a meeting is expected to be in (ISO 639-1). An org may add its own. */
export const DEFAULT_LANGUAGES = ["sv", "en"] as const;

/** ISO 639-3 / variants ElevenLabs may report → the 639-1 code we compare with. */
const ALIASES: Record<string, string> = {
  swe: "sv",
  eng: "en",
  nor: "no",
  nob: "no",
  nb: "no",
  nno: "no",
  nn: "no",
  dan: "da",
  fin: "fi",
  deu: "de",
  ger: "de",
  fra: "fr",
  fre: "fr",
  spa: "es",
  hin: "hi",
  cmn: "zh",
  zho: "zh",
  chi: "zh",
  jpn: "ja",
  kor: "ko",
  ara: "ar",
  rus: "ru",
  ukr: "uk",
};

/** A language code as a lower-case 639-1 code where we know one ("swe" → "sv", "en-US" → "en"). */
export function normLang(lang: string | null | undefined): string | null {
  if (!lang) return null;
  const base = lang.trim().toLowerCase().split(/[-_]/)[0];
  if (!base) return null;
  return ALIASES[base] ?? base;
}

/** Letters of scripts no Swedish or English meeting is written in. */
const FOREIGN_SCRIPT = /[\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Tamil}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Cyrillic}\p{Script=Thai}\p{Script=Greek}]/gu;
const LETTER = /\p{L}/gu;

/** Share of a line's letters that must be of a foreign script. A stray "€" or name won't count. */
const SCRIPT_SHARE = 0.3;
/** A detected language alone needs a line at least this many words long (short lines are noisy). */
const LANG_MIN_WORDS = 3;

export type DriftReason = "script" | "lang";

/**
 * Did this line drift? "script": a good share of its letters are of a foreign script, whatever
 * language was reported. "lang": the reported language is none of the meeting's, on a line long
 * enough for that to mean something. `allowed`: 639-1 codes (default sv, en).
 */
export function driftReason(text: string, lang: string | null | undefined, allowed: readonly string[] = DEFAULT_LANGUAGES): DriftReason | null {
  const letters = text.match(LETTER)?.length ?? 0;
  if (letters === 0) return null;
  const foreign = text.match(FOREIGN_SCRIPT)?.length ?? 0;
  if (foreign / letters >= SCRIPT_SHARE) return "script";
  const code = normLang(lang);
  if (!code) return null;
  const ok = new Set(allowed.map((a) => normLang(a)).filter(Boolean));
  if (ok.has(code)) return null;
  const words = text.trim().split(/\s+/).filter((w) => /\p{L}/u.test(w)).length;
  return words >= LANG_MIN_WORDS ? "lang" : null;
}

/**
 * The language to re-hear a drifted line in: the most common allowed language among the meeting's
 * recent lines (newest last), weighted by length so "Ja." doesn't outvote a paragraph. Ties and an
 * empty history go to `fallback`.
 */
export function dominantLanguage(
  recent: { text: string; lang?: string | null }[],
  fallback: string,
  allowed: readonly string[] = DEFAULT_LANGUAGES,
  lastN = 40,
): string {
  const ok = new Set(allowed.map((a) => normLang(a)!));
  const weight = new Map<string, number>();
  for (const r of recent.slice(-lastN)) {
    const code = normLang(r.lang);
    if (!code || !ok.has(code) || driftReason(r.text, r.lang, allowed)) continue;
    weight.set(code, (weight.get(code) ?? 0) + Math.max(1, r.text.length));
  }
  const fb = normLang(fallback) ?? "sv";
  let best = fb;
  let bestW = weight.get(fb) ?? 0;
  for (const [code, w] of weight) {
    if (w > bestW) {
      best = code;
      bestW = w;
    }
  }
  return best;
}

/** A word from the batch model: seconds from the start of the audio file. */
export interface HeardWord {
  text: string;
  start: number;
  end: number;
  type?: string;
}

/** Slack around a line's window, ms: the browser and ElevenLabs' clocks differ a little. */
export const WINDOW_SLACK_MS = 600;

/**
 * The words of one audio chunk that fall in a line's window (epoch ms), joined as text. A word
 * belongs to the line when its middle is inside the window (± slack). Spacing tokens are dropped
 * and the words re-joined with single spaces.
 */
export function wordsInWindow(words: HeardWord[], chunkStartMs: number, lineStartMs: number, lineEndMs: number, slackMs = WINDOW_SLACK_MS): string[] {
  const from = lineStartMs - slackMs;
  const to = lineEndMs + slackMs;
  const out: string[] = [];
  for (const w of words) {
    if (w.type && w.type !== "word") continue;
    const text = w.text.trim();
    if (!text || !Number.isFinite(w.start) || !Number.isFinite(w.end)) continue;
    const mid = chunkStartMs + ((w.start + w.end) / 2) * 1000;
    if (mid >= from && mid <= to) out.push(text);
  }
  return out;
}

/** The re-heard text, or null when it says nothing better than the original (empty, or drifted too). */
export function acceptFix(original: string, heard: string, forced: string, allowed: readonly string[] = DEFAULT_LANGUAGES): string | null {
  const text = heard.replace(/\s+/g, " ").trim().slice(0, 2000);
  if (!text || text === original.trim()) return null;
  if (driftReason(text, forced, allowed)) return null;
  return text;
}
