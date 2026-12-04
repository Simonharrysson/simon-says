// Who is speaking, from what is said (smart names). Pure, no Claude, no database.
//
//   - Self-introductions: "Hej, jag heter Miguel", "Hi, I'm Miguel", "Hej, det är Anna här". A clear
//     one (`sure`: a greeting, then the name) MAY name the speaker's label for certain, all through
//     the meeting (lib/names/smart.ts adds the spoofing checks). Without a greeting ("Det är Anna",
//     "Jag heter Anna") it is only a hint for the name round's Claude call (no call of its own).
//   - Being addressed: "Magnus, you take the lead" and a reply from a different label within ~5 s
//     → that label MIGHT be Magnus: a suggestion to confirm ("Magnus?"), never a fact. Only names
//     from the candidate set (the event's invitees, the org's people, names confirmed in its earlier
//     meetings), only when the name starts or ends the sentence, and only when that label gets no
//     other name.
//
// Only speech is read: never presented content, slides or the Organisation line.

import { matchKnown } from "./extract";
import { validName } from "./validate";

export interface CueSegment {
  el_session_id: string;
  /** The line's key parts (to look up its recognised voice); absent in pure callers. */
  segment_index?: number;
  run_index?: number;
  /** Raw diarization label ("unknown": not a person). */
  speaker: string;
  text: string;
  start_ms: number;
  end_ms?: number | null;
}

export interface Intro {
  elSessionId: string;
  /** The resolved label (through merges). */
  speakerLabel: string;
  name: string;
  atMs: number;
  /** A clear self-introduction (a greeting, then the name); false: a hint for the name round only. */
  sure: boolean;
  /** The line it was said on. */
  line?: CueSegment;
}

export interface Addressed {
  elSessionId: string;
  speakerLabel: string;
  /** The candidate's spelling. */
  name: string;
}

/** A reply within this long after the line that addressed someone. */
export const ADDRESSED_REPLY_MS = 5_000;

// A capitalised word (ASR capitalises names), optionally a second one for a surname.
const WORD = "\\p{Lu}[\\p{Ll}\\p{M}'’-]+";
const NAME = `(${WORD}(?:[ -]${WORD})?)`;
/** Case-insensitive letters for a fixed phrase (no `i` flag: with it \p{Lu} matches lowercase too). */
const ci = (phrase: string) =>
  phrase.replace(/\p{L}/gu, (c) => (c.toLocaleLowerCase("sv") === c.toLocaleUpperCase("sv") ? c : `[${c.toLocaleLowerCase("sv")}${c.toLocaleUpperCase("sv")}]`)).replace(/'/g, "['’]");
const any = (...phrases: string[]) => `(?:${phrases.map(ci).join("|")})`;
// Where a sentence starts: the line's start or after . ! ? (and a greeting before it).
const START = "(?:^|[.!?…]\\s+)";
const GREETING = `(?:${any("hej", "hejsan", "tjena", "hallå", "god morgon", "hi", "hello", "hey", "good morning")}(?:\\s+${any("allihop", "alla", "everyone", "all")})?[,!.]?\\s+)`;

/** Words that look like a name after "I'm"/"Det är" but are not one ("Says": the app, "Simon Says"). */
const NOT_NAMES = new Set(
  [
    "jag", "det", "du", "vi", "ni", "han", "hon", "här", "nu", "inte", "bara", "också", "väl", "alltså", "ju",
    "sorry", "sure", "fine", "good", "great", "glad", "happy", "here", "not", "just", "also", "going", "back", "done",
    "ready", "the", "a", "an", "so", "okay", "ok", "really", "still", "very", "on", "in", "at", "from", "with",
    "says", "google", "teams", "zoom", "meet",
  ].map((w) => w.toLocaleLowerCase("sv")),
);

const ok = (raw: string): string | null => {
  const words = raw.split(/[ ]/);
  if (words.some((w) => NOT_NAMES.has(w.toLocaleLowerCase("sv")))) return null;
  return validName(raw);
};

// What a self-introduction says, after the greeting (if any).
const SAYS = [
  `(?:${ci("och")}\\s+)?${any("jag heter", "mitt namn är")}\\s+${NAME}`,
  `${ci("det är")}\\s+${NAME}\\s+här\\b`,
  `${any("my name is", "my name's", "I'm", "I am")}\\s+${NAME}`,
  `${ci("this is")}\\s+${NAME}\\s+(?:here|speaking)\\b`,
];
// Clear only WITH a greeting at a sentence start ("Hej, jag heter Miguel", "Hi, I'm Miguel"):
// without one the same words are easily something else (quoting, a role, a slide read aloud).
const SURE: RegExp[] = SAYS.map((says) => new RegExp(`${START}${GREETING}${says}`, "gu"));
// Unclear: may be a self-introduction (Claude decides, inside the name round). Never certain.
const HINT: RegExp[] = [
  ...SAYS.map((says) => new RegExp(`${START}${says}`, "gu")),
  new RegExp(`${START}${GREETING}?${ci("det är")}\\s+${NAME}(?=[,.!?]|$)`, "gu"),
  new RegExp(`^${NAME}\\s+här\\b`, "gu"),
];

/** Names at a sentence start: the case-insensitive patterns still need a capitalised name. */
function matches(patterns: RegExp[], text: string): string[] {
  const out: string[] = [];
  for (const re of patterns) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      const raw = m[1];
      if (!/^\p{Lu}/u.test(raw)) continue;
      const name = ok(raw);
      if (name) out.push(name);
    }
  }
  return out;
}

const norm = (s: string) => s.normalize("NFC").toLocaleLowerCase("sv").replace(/\s+/g, " ").trim();

/**
 * Self-introductions per resolved label. `resolve` maps a raw label to its resolved one (merges).
 * Sure only when it is unambiguous: one clear name for that label in the whole session, and no
 * other label of the session introduced itself by that name. Otherwise every name found is a hint.
 */
export function findIntroductions(segments: CueSegment[], resolve: (sessionId: string, raw: string) => string = (_s, r) => r): Intro[] {
  const found: Intro[] = [];
  for (const s of segments) {
    if (s.speaker === "unknown") continue;
    const text = s.text.replace(/\s*\n\s*/g, " ").trim();
    const speakerLabel = resolve(s.el_session_id, s.speaker);
    const sure = matches(SURE, text);
    for (const name of sure) found.push({ elSessionId: s.el_session_id, speakerLabel, name, atMs: s.start_ms, sure: true, line: s });
    if (sure.length) continue;
    for (const name of new Set(matches(HINT, text))) found.push({ elSessionId: s.el_session_id, speakerLabel, name, atMs: s.start_ms, sure: false, line: s });
  }
  // One clear name per label, and each name for one label only (labels can mix people).
  const namesOf = new Map<string, Set<string>>();
  const labelsOf = new Map<string, Set<string>>();
  for (const f of found.filter((x) => x.sure)) {
    const lk = `${f.elSessionId}::${f.speakerLabel}`;
    const nk = `${f.elSessionId}::${norm(f.name)}`;
    namesOf.set(lk, (namesOf.get(lk) ?? new Set()).add(norm(f.name)));
    labelsOf.set(nk, (labelsOf.get(nk) ?? new Set()).add(lk));
  }
  const seen = new Set<string>();
  const out: Intro[] = [];
  for (const f of found) {
    const lk = `${f.elSessionId}::${f.speakerLabel}`;
    const sure =
      f.sure && (namesOf.get(lk)?.size ?? 0) === 1 && (labelsOf.get(`${f.elSessionId}::${norm(f.name)}`)?.size ?? 0) === 1;
    const key = `${lk}::${norm(f.name)}::${sure}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...f, sure });
  }
  return out;
}

/** Speaking TO someone: a second-person word, or a question. */
const YOU = new RegExp(`(?:^|[^\\p{L}])${any("du", "dig", "din", "ditt", "dina", "ni", "er", "you", "your", "yours")}(?=$|[^\\p{L}])`, "u");

/**
 * A name that opens ("Magnus, you take the lead") or closes ("Vad tycker du, Karin?") a sentence
 * spoken TO that person (a second-person word or a question). "Jonas Holm, kassör" (introducing
 * oneself) is not addressing anyone.
 */
export function addressedNames(text: string): string[] {
  const out: string[] = [];
  const sentences = text.replace(/\s*\n\s*/g, " ").split(/(?<=[.!?…])\s+/);
  for (const raw of sentences) {
    const s = raw.trim();
    const open = new RegExp(`^${NAME}\\s*[,:]\\s+(.+)$`, "u").exec(s);
    const close = new RegExp(`^(.+?),\\s*${NAME}\\s*([.!?…]*)$`, "u").exec(s);
    if (open && (YOU.test(open[2]) || open[2].trim().endsWith("?"))) {
      const name = ok(open[1]);
      if (name) out.push(name);
    }
    if (close && (YOU.test(close[1]) || close[3].includes("?"))) {
      const name = ok(close[2]);
      if (name) out.push(name);
    }
  }
  return out;
}

/**
 * Suggestions from being addressed. `candidates`: the only names it may use (invitees, the org's
 * people, earlier confirmed names). `named`: names already on a label of the session (resolved
 * label → name; a name another label has is never suggested). `open`: labels that may get one.
 */
export function findAddressed(
  segments: CueSegment[],
  candidates: string[],
  opts: {
    resolve?: (sessionId: string, raw: string) => string;
    named?: Map<string, string>;
    open?: (sessionId: string, label: string) => boolean;
  } = {},
): Addressed[] {
  if (!candidates.length) return [];
  const resolve = opts.resolve ?? ((_s, r) => r);
  const named = opts.named ?? new Map<string, string>();
  const takenNames = new Set([...named.values()].map(norm));
  const bySession = new Map<string, CueSegment[]>();
  for (const s of segments) if (s.speaker !== "unknown") bySession.set(s.el_session_id, [...(bySession.get(s.el_session_id) ?? []), s]);
  const got = new Map<string, Set<string>>();
  for (const [sessionId, list] of bySession) {
    const sorted = [...list].sort((a, b) => a.start_ms - b.start_ms);
    for (let i = 0; i < sorted.length; i++) {
      const line = sorted[i];
      const from = resolve(sessionId, line.speaker);
      const end = Number(line.end_ms ?? line.start_ms);
      // The direct reply: the next line by a different label, not later than the window.
      let reply: CueSegment | null = null;
      for (let j = i + 1; j < sorted.length; j++) {
        if (resolve(sessionId, sorted[j].speaker) === from) {
          if (sorted[j].start_ms > end + ADDRESSED_REPLY_MS) break;
          continue;
        }
        reply = sorted[j];
        break;
      }
      if (!reply || reply.start_ms - end > ADDRESSED_REPLY_MS) continue;
      const to = resolve(sessionId, reply.speaker);
      // A line that introduces its own speaker addresses nobody.
      if (matches(SURE, line.text).length || matches(HINT, line.text).length) continue;
      for (const heard of addressedNames(line.text)) {
        const match = matchKnown(heard, candidates);
        // Only a candidate: exactly as known, or a first name only one candidate has.
        const isCandidate = candidates.some((c) => norm(c) === norm(match.name));
        const sharedFirst = !match.exact && norm(match.name) === norm(heard);
        if (!isCandidate || sharedFirst) continue;
        const key = `${sessionId}::${to}`;
        got.set(key, (got.get(key) ?? new Set()).add(match.name));
        // The addresser is not who they address.
        if (named.get(`${sessionId}::${from}`) && norm(named.get(`${sessionId}::${from}`)!) === norm(match.name)) got.get(key)!.add("\u0000conflict");
      }
    }
  }
  const out: Addressed[] = [];
  for (const [key, names] of got) {
    if (names.size !== 1) continue; // two different names (or a conflict): no suggestion
    const [sessionId, label] = key.split("::");
    const name = [...names][0];
    if (named.has(key) || takenNames.has(norm(name))) continue;
    if (opts.open && !opts.open(sessionId, label)) continue;
    out.push({ elSessionId: sessionId, speakerLabel: label, name });
  }
  return out;
}
