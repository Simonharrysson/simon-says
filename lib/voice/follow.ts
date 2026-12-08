// Röster: which sentence of Konto → "Din röst" is being read. While the person reads the sentences
// aloud, the mic goes to ElevenLabs' realtime speech-to-text (a short session of its own,
// /api/voice/follow) and its running transcript is matched here, word by word, against the
// sentences on screen. The text is used only for this, in the browser, and never stored. Pure, so
// it is unit-tested (follow.test.ts) with transcripts shaped like ElevenLabs' (one cumulative
// partial that gets revised), several of them recorded from the real service.
//
// It moves on only on words heard, never on time or silence: a sentence is done when its last word
// was heard, in its place (the word before it, or most of the sentence, heard too); or when the
// reader is heard reading the next one (one of its first words, a long one, once most of this one
// was heard; two of its words in a row once half of it was; else three). A short word alone ("is",
// "a") never does: it is too easily a misheard bit of this sentence. A pause, however long, never moves it, so a breath at a comma or a
// hesitation before the last word stays on the sentence. Within a sentence it keeps the furthest
// word heard (for the cursor and the tests): never back, never past what was said. It forgives:
// case, punctuation, missing å/ä/ö, "sjutton" heard as "17", a misheard word (a close spelling
// counts), a skipped word or two. A word far ahead of the cursor (a repeat, a stray match) counts
// only when the word after it matches too.

/** A heard word may match this many sentence words from the cursor (the next, or skip one or two). */
export const WINDOW = 3;
/** Further ahead (a reader who skipped a stretch), a match needs the next word to match too. */
export const RESYNC = 12;
/** Most of a sentence: with this share heard, one of the next sentence's first words takes over, if it is this long. */
export const DONE_SHARE = 0.8;
export const LONE_WORD_MIN = 4;
/** Its last word ends a sentence with the word before it, or with this share of it heard. */
export const DONE_SHARE_WITH_LAST = 0.5;
/** Words of the next sentence in a row that take over: two once half of this one was heard, else three. */
export const HALF = 0.5;
export const NEXT_RUN = 3;

// Numbers said as words: both "17" and "sjutton" become "17". One ("en", "ett", "one") is left
// out: in Swedish they are mostly articles.
const NUMBERS: Record<string, string> = {
  tva: "2", tre: "3", fyra: "4", fem: "5", sex: "6", sju: "7", atta: "8", nio: "9", tio: "10",
  elva: "11", tolv: "12", tretton: "13", fjorton: "14", femton: "15", sexton: "16", sjutton: "17",
  arton: "18", nitton: "19", tjugo: "20", trettio: "30", fyrtio: "40", femtio: "50",
  two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", ten: "10",
  eleven: "11", twelve: "12", thirteen: "13", fourteen: "14", fifteen: "15", sixteen: "16",
  seventeen: "17", eighteen: "18", nineteen: "19", twenty: "20", thirty: "30", forty: "40", fifty: "50",
};

/** Text → comparable words: lower case, no marks (å → a), no punctuation, numbers as digits. */
export function tokens(text: string): string[] {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map((w) => NUMBERS[w] ?? w);
}

/** The edits that turn a into b (Levenshtein), stopping early past `max`. */
function distance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      best = Math.min(best, cur[j]);
    }
    if (best > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

/** Heard as this word: the same, or a close spelling (none for short words and numbers). */
export function same(heard: string, word: string): boolean {
  if (heard === word) return true;
  const n = Math.max(heard.length, word.length);
  if (n <= 3 || /\d/.test(heard) || /\d/.test(word)) return false;
  return distance(heard, word, n <= 6 ? 1 : 2) <= (n <= 6 ? 1 : 2);
}

interface Target {
  key: string;
  /** The word on screen it belongs to. */
  word: number;
}
export interface ScriptSentence {
  targets: Target[];
  /** Words to hear (a dash or other mark is not one). */
  count: number;
}
export interface Script {
  sentences: ScriptSentence[];
}

/** The sentences as words to hear, each tied to its word on screen (splitWords below). */
export function makeScript(texts: string[]): Script {
  return {
    sentences: texts.map((text) => {
      const targets = splitWords(text).flatMap((w, word) => tokens(w).map((key) => ({ key, word })));
      return { targets, count: targets.length };
    }),
  };
}

/** A sentence's words; a lone dash or other mark rides with the word before it (it is not read). */
export function splitWords(text: string): string[] {
  const out: string[] = [];
  for (const w of text.split(/\s+/).filter(Boolean)) {
    if (out.length && !/[\p{L}\p{N}]/u.test(w)) out[out.length - 1] += ` ${w}`;
    else out.push(w);
  }
  return out;
}

export interface FollowState {
  /** The sentence being read; the number of sentences once all are done. */
  sentence: number;
  /** The furthest word on screen heard in it; -1 before any. */
  word: number;
  /** How many of its words were heard. */
  matched: number;
  /** Most of it heard: the next sentence's first word takes over. */
  ready: boolean;
  /** Where in the transcript this sentence starts (words before it belong to earlier ones). */
  offset: number;
  /**
   * The transcript's last words before `offset`: the boundary is found again by them, so a revised
   * transcript (ElevenLabs merges "Simon sägs" into "Simons") never moves it.
   */
  anchor: string[];
}

/** How far a revision may have moved the boundary (words either way). */
export const RELOCATE = 4;

export function initialFollow(): FollowState {
  return { sentence: 0, word: -1, matched: 0, ready: false, offset: 0, anchor: [] };
}

/**
 * The boundary in a new transcript: right after its anchor words, nearest to where it was. Not
 * found (a revision dropped the words around it for now): where it was, so a transcript that
 * shrinks and grows back never hands the last sentence's words to this one.
 */
function relocate(heard: string[], offset: number, anchor: string[]): number {
  if (!anchor.length) return offset;
  let best = -1;
  for (let p = Math.max(anchor.length, offset - RELOCATE); p <= Math.min(heard.length, offset + RELOCATE); p++) {
    if (anchor.every((a, k) => same(heard[p - anchor.length + k], a)) && (best === -1 || Math.abs(p - offset) < Math.abs(best - offset))) best = p;
  }
  return best === -1 ? offset : best;
}

function isReady(matched: ReadonlySet<number>, count: number): boolean {
  return count === 0 || matched.size >= Math.ceil(DONE_SHARE * count);
}

/** Its last word heard, in its place: with the word before it, or with most of the sentence. */
function isFinished(matched: ReadonlySet<number>, count: number): boolean {
  if (count === 0) return true;
  if (!matched.has(count - 1)) return false;
  return count < 2 || matched.has(count - 2) || matched.size >= Math.ceil(DONE_SHARE_WITH_LAST * count);
}

/** The first target in [from, to) the heard word matches (and, if `then` is given, the next one `then`). */
function find(t: Target[], from: number, to: number, word: string, then?: string): number {
  for (let j = from; j < Math.min(to, t.length); j++) {
    if (same(word, t[j].key) && (then === undefined || (j + 1 < t.length && same(then, t[j + 1].key)))) return j;
  }
  return -1;
}

/** Heard words from `i` are `run` targets of `t` in a row, starting within its first RESYNC. */
function runAt(t: Target[], heard: string[], i: number, run: number): boolean {
  if (i + run > heard.length) return false;
  for (let j = 0; j + run <= Math.min(t.length, RESYNC + run - 1); j++) {
    let k = 0;
    while (k < run && same(heard[i + k], t[j + k].key)) k++;
    if (k === run) return true;
  }
  return false;
}

/**
 * Match the transcript's words from `offset` against one sentence. Stops where the sentence ends
 * (`end`: its last word heard, in its place) or where the next one starts (`cross`), as transcript
 * indexes: the words from there on belong to the next sentence.
 */
function align(s: ScriptSentence, next: ScriptSentence | null, heard: string[], offset: number) {
  const matched = new Set<number>();
  let pos = 0;
  for (let i = offset; i < heard.length; i++) {
    const w = heard[i];
    let j = find(s.targets, pos, pos + WINDOW, w);
    if (j === -1 && i + 1 < heard.length) {
      j = find(s.targets, pos, pos + RESYNC, w, heard[i + 1]);
      if (j !== -1) {
        matched.add(j).add(j + 1);
        pos = j + 2;
        i++;
        if (isFinished(matched, s.count)) return { matched, end: i + 1 };
        continue;
      }
    }
    if (j !== -1) {
      matched.add(j);
      pos = j + 1;
      if (isFinished(matched, s.count)) return { matched, end: i + 1 };
      continue;
    }
    if (next && ((w.length >= LONE_WORD_MIN && isReady(matched, s.count) && find(next.targets, 0, WINDOW, w) !== -1) || runAt(next.targets, heard, i, matched.size >= Math.ceil(HALF * s.count) ? 2 : NEXT_RUN))) return { matched, end: i };
  }
  return { matched, end: null };
}

function summary(s: ScriptSentence, matched: ReadonlySet<number>) {
  let word = -1;
  for (const j of matched) word = Math.max(word, s.targets[j].word);
  return { word, matched: matched.size, ready: isReady(matched, s.count) };
}

export interface Heard {
  /** The segments ElevenLabs has committed (at the reader's pauses), in order. */
  committed: string;
  /** The segment it is still hearing: revised with every partial, empty after a commit. */
  partial: string;
}

/**
 * A realtime message into the running transcript (null: not a transcript). A follow session's
 * commits come without a segment index (lib/elevenlabs/events.ts parseEvent wants one, for the
 * meeting), and after each commit the partial starts over: missing a commit loses every word read
 * before the reader's pause.
 */
export function followMessage(h: Heard, raw: string): Heard | null {
  let m: { message_type?: unknown; text?: unknown };
  try {
    m = JSON.parse(raw) as typeof m;
  } catch {
    return null;
  }
  const text = typeof m?.text === "string" ? m.text : "";
  if (m?.message_type === "partial_transcript") return { committed: h.committed, partial: text };
  if (m?.message_type === "committed_transcript") return { committed: `${h.committed} ${text}`.trim(), partial: "" };
  return null;
}

/** The running transcript as one text, for followHeard. */
export const heardText = (h: Heard) => `${h.committed} ${h.partial}`.trim();

/** A new transcript (everything heard so far, committed and partial, as one text). */
export function followHeard(state: FollowState, script: Script, text: string): FollowState {
  const n = script.sentences.length;
  if (state.sentence >= n) return state;
  const heard = tokens(text);
  let sentence = state.sentence;
  let offset = relocate(heard, state.offset, state.anchor);
  let anchor = state.anchor;
  for (;;) {
    const s = script.sentences[sentence];
    const next = sentence + 1 < n ? script.sentences[sentence + 1] : null;
    const { matched, end } = align(s, next, heard, offset);
    if (end !== null) {
      sentence++;
      offset = end;
      anchor = heard.slice(Math.max(0, end - 2), end);
      if (sentence >= n) return { ...initialFollow(), sentence, offset, anchor };
      continue;
    }
    const now = summary(s, matched);
    // Never back: a revised (shorter) transcript keeps what the sentence already had.
    if (sentence === state.sentence) {
      if (offset === state.offset && now.word <= state.word && now.matched <= state.matched && (!now.ready || state.ready)) return state;
      return {
        sentence,
        offset,
        anchor,
        word: Math.max(state.word, now.word),
        matched: Math.max(state.matched, now.matched),
        ready: state.ready || now.ready,
      };
    }
    return { sentence, offset, anchor, ...now };
  }
}
