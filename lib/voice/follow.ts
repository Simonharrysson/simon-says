// Röster: the word cursor of Konto → "Din röst". While the person reads the sentences aloud, the
// mic goes to ElevenLabs' realtime speech-to-text (a short session of its own, /api/voice/follow)
// and its running transcript is matched here, word by word, against the sentence on screen. The
// text is used only for this, in the browser, and never stored. Pure, so it is unit-tested
// (follow.test.ts) with transcripts shaped like ElevenLabs' (cumulative partials that get revised).
//
// The cursor is the furthest word of the sentence that was heard: it never moves back, and never
// past what was said. It forgives: case, punctuation, missing å/ä/ö, "sjutton" heard as "17", a
// misheard word (a close spelling counts), a skipped word or two. A word far ahead of the cursor
// (a repeat, a stray match) counts only when the word after it matches too. A sentence is done
// when most of it was heard (≥ 80 %, or its last two words, or its last word and ≥ 60 %) and the
// reader pauses; read straight on and the next sentence's first words take over at once.

/** A heard word may match this many sentence words from the cursor (the next, or skip one or two). */
export const WINDOW = 3;
/** Further ahead (a reader who skipped a stretch), a match needs the next word to match too. */
export const RESYNC = 12;
/** A sentence is done when this share of it was heard (and the reader pauses). */
export const DONE_SHARE = 0.8;
/** …or its last word and this share. */
export const DONE_SHARE_WITH_LAST = 0.6;
/** The pause that ends a sentence: shorter once its last word was heard. */
export const PAUSE_MS = 900;
export const PAUSE_AFTER_LAST_MS = 500;
/**
 * Heard too poorly to be sure (an accent, a noisy room), but the reader has read it (enough voice
 * for the sentence) and is waiting: after this long a pause, on to the next anyway. Never a dead end.
 */
export const STALL_PAUSE_MS = 1800;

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
  /** Heard enough of it to move on at a pause. */
  ready: boolean;
  /** Its last word was heard. */
  last: boolean;
  /** Where in the transcript this sentence starts (words before it belong to earlier ones). */
  offset: number;
  /**
   * The transcript's last words before `offset`: the boundary is found again by them, so a revised
   * transcript (ElevenLabs merges "Simon sägs" into "Simons") never moves it.
   */
  anchor: string[];
  /** Words in the latest transcript, and its last two. */
  heard: number;
  tail: string[];
}

/** How far a revision may have moved the boundary (words either way). */
export const RELOCATE = 4;

export function initialFollow(): FollowState {
  return { sentence: 0, word: -1, matched: 0, ready: false, last: false, offset: 0, anchor: [], heard: 0, tail: [] };
}

/** The boundary in a new transcript: right after its anchor words, nearest to where it was. */
function relocate(heard: string[], offset: number, anchor: string[]): number {
  if (!anchor.length) return Math.min(offset, heard.length);
  let best = -1;
  for (let p = Math.max(anchor.length, offset - RELOCATE); p <= Math.min(heard.length, offset + RELOCATE); p++) {
    if (anchor.every((a, k) => same(heard[p - anchor.length + k], a)) && (best === -1 || Math.abs(p - offset) < Math.abs(best - offset))) best = p;
  }
  return best === -1 ? Math.min(offset, heard.length) : best;
}

function isReady(matched: ReadonlySet<number>, count: number): boolean {
  if (count === 0) return true;
  const last = matched.has(count - 1);
  const lastTwo = last && (count < 2 || matched.has(count - 2));
  return matched.size >= Math.ceil(DONE_SHARE * count) || lastTwo || (last && matched.size >= Math.ceil(DONE_SHARE_WITH_LAST * count));
}

/** The first target in [from, to) the heard word matches (and, if `then` is given, the next one `then`). */
function find(t: Target[], from: number, to: number, word: string, then?: string): number {
  for (let j = from; j < Math.min(to, t.length); j++) {
    if (same(word, t[j].key) && (then === undefined || (j + 1 < t.length && same(then, t[j + 1].key)))) return j;
  }
  return -1;
}

/**
 * Match the transcript's words from `offset` against one sentence. Stops where, with the sentence
 * read enough, a word starts the next one (`cross`: its index in the transcript).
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
        continue;
      }
    }
    if (j !== -1) {
      matched.add(j);
      pos = j + 1;
      continue;
    }
    if (next && isReady(matched, s.count) && find(next.targets, 0, WINDOW, w) !== -1) return { matched, cross: i };
  }
  return { matched, cross: null };
}

function summary(s: ScriptSentence, matched: ReadonlySet<number>) {
  let word = -1;
  for (const j of matched) word = Math.max(word, s.targets[j].word);
  return { word, matched: matched.size, ready: isReady(matched, s.count), last: matched.has(s.count - 1) };
}

/** A new transcript (everything heard so far, committed and partial, as one text). */
export function followHeard(state: FollowState, script: Script, text: string): FollowState {
  const n = script.sentences.length;
  const heard = tokens(text);
  const tail = heard.slice(-2);
  if (state.sentence >= n) return { ...state, heard: heard.length, tail };
  let sentence = state.sentence;
  let offset = relocate(heard, state.offset, state.anchor);
  let anchor = state.anchor;
  for (;;) {
    const s = script.sentences[sentence];
    const next = sentence + 1 < n ? script.sentences[sentence + 1] : null;
    const { matched, cross } = align(s, next, heard, offset);
    if (cross !== null) {
      sentence++;
      offset = cross;
      anchor = heard.slice(Math.max(0, cross - 2), cross);
      continue;
    }
    const now = summary(s, matched);
    // Never back: a revised (shorter) transcript keeps what the sentence already had.
    if (sentence === state.sentence) {
      return {
        sentence,
        offset,
        anchor,
        heard: heard.length,
        tail,
        word: Math.max(state.word, now.word),
        matched: Math.max(state.matched, now.matched),
        ready: state.ready || now.ready,
        last: state.last || now.last,
      };
    }
    return { sentence, offset, anchor, heard: heard.length, tail, ...now };
  }
}

/**
 * The reader has been quiet for `quietMs`: a sentence heard enough is done; one heard poorly is done
 * too after a longer pause, if there was `enoughVoice` for it (the page measures that).
 */
export function followPause(state: FollowState, script: Script, quietMs: number, enoughVoice = false): FollowState {
  if (state.sentence >= script.sentences.length) return state;
  const done = state.ready ? quietMs >= (state.last ? PAUSE_AFTER_LAST_MS : PAUSE_MS) : enoughVoice && quietMs >= STALL_PAUSE_MS;
  return done ? followNext(state, script) : state;
}

/** Skip to the next sentence (the "Nästa" button, or reading without the transcript). */
export function followNext(state: FollowState, script: Script): FollowState {
  if (state.sentence >= script.sentences.length) return state;
  return { ...initialFollow(), sentence: state.sentence + 1, offset: state.heard, anchor: state.tail, heard: state.heard, tail: state.tail };
}
