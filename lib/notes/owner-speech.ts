// A task's owner from what was said (pure): when nobody was named for a task, the line it was
// said in (its source moment, 0069) may be its owner's own "jag bokar lokalen" / "I'll send it".
// Only certain claims: the speaker of that line must be known for sure (a person's naming of the
// label, a confirmed name-round name, or the line's own voice at ≥ 85; SpokenLine.certain), and
// one clause of the line must be a plain first-person promise about this very task (its verb or
// its object is in the clause). Never from "vi", a question, a negation, a past tense, an
// opinion, a maybe, an "if", a "nu"/"now" (done in the meeting itself), reported speech ("hon sa: jag fixar det") or another person as
// subject; never when the sources point at two people. When in doubt: no owner.
// Applied in code on the meeting's final notes pass (lib/meetings/tick.ts), never in the prompt.

const SV_VERBS =
  "tar|fixar|skickar|bokar|ordnar|gör|kollar|mejlar|mailar|ringer|sköter|skriver|lägger|sätter|bjuder|kontaktar|beställer|köper|förbereder|delar|uppdaterar|sammanställer|frågar|löser|planerar|skapar|kallar|meddelar|svarar|startar|hämtar|ansvarar";
const SV_INF =
  "ta|fixa|skicka|boka|ordna|göra|kolla|mejla|maila|ringa|sköta|skriva|lägga|sätta|bjuda|kontakta|beställa|köpa|förbereda|dela|uppdatera|sammanställa|fråga|lösa|planera|skapa|kalla|meddela|svara|starta|hämta|ansvara";
const OBJ = "det|den|dem|dom|de|detta";
/** A word ends here (\b is not Unicode-aware: "gör", "köper"). */
const END = "(?=$|[\\s,.;:!?])";
const START = "(?:^|\\s)";

/** Each pattern's group 1 is the verb, so the task check can read it. */
const SV_PATTERNS = [
  // "jag skickar länken", "jag tar det", "jag ansvarar för …"
  new RegExp(`${START}jag (${SV_VERBS})${END}`),
  // "jag ska boka", "jag kan ta det", "jag kommer_att skicka", "jag ska ta och fixa"
  new RegExp(`${START}jag (?:ska|kan|kommer_att|tänker) (?:ta och )?(${SV_INF})${END}`),
  // "det tar jag", "den fixar jag", "lokalen bokar jag"
  new RegExp(`${START}(?:${OBJ}|\\S+) (${SV_VERBS}) jag${END}`),
  // "det kan jag ta", "det ska jag göra"
  new RegExp(`${START}(?:${OBJ}|\\S+) (?:ska|kan) jag (?:ta och )?(${SV_INF})${END}`),
];

/** "I'll send", "I will book", "I'm going to call", "I can take": group 1 is the verb. */
const EN_PATTERN = /(?:^|\s)i(?:'ll| will| am going to|'m going to| am gonna|'m gonna| can)(?: also| just| then)? ([a-z]+)(?=$|[\s,.;:!?])/;

/** Words that make a promise uncertain or not one: negation, maybe, if, would, past or opinion, or
 * done in the meeting itself ("jag skickar det nu", "I'm sending it now": no task for after it). */
const SV_NOT = new RegExp(
  `${START}(?:inte|aldrig|ej|icke|kanske|nog|om|ifall|skulle|borde|möjligen|eventuellt|kunde|tror|tycker|tyckte|trodde|har|hade|var|vet|vill|nu|redan)${END}`,
);
const EN_NOT = /(?:^|\s)(?:not|never|maybe|might|could|would|should|if|perhaps|probably|unless|think|thought|guess|had|have|was|did|wish|now|already)(?=$|[\s,.;:!?])|n't(?=$|[\s,.;:!?])/;
/** Shared or someone else's: "jag och Erik", "me and Anna", "vi", "we", "du", "you". */
const SHARED = new RegExp(`${START}(?:vi|oss|du|ni|we|us|you|jag och|och jag|me and|and i)${END}`);
/** Reported speech: the "jag" may be someone else's words ("hon sa: jag fixar det"). */
const REPORTED = new RegExp(
  `${START}(?:sa|sade|säger|sagt|berättade|berättar|nämnde|nämner|lovade|skrev|said|says|say|told|tells|promised|wrote|mentioned)${END}`,
);

const STOP = new Set(
  "jag det den dem dom de detta och att till med på för om i av en ett som så nu bara också sen då här där the a an it to and of for on in at with this that".split(" "),
);

/** A rough stem, so "bokar", "boka" and "bokningen"… at least "bokar"/"boka", "lokalen"/"lokal" meet. */
function stem(w: string): string {
  for (const end of ["arna", "orna", "erna", "ande", "ing", "ar", "er", "or", "en", "et", "na", "es", "ed", "s", "a", "r", "e"]) {
    if (w.endsWith(end) && w.length - end.length >= 2) return w.slice(0, -end.length);
  }
  return w;
}

const words = (s: string) =>
  s
    .toLocaleLowerCase("sv")
    .split(/[^\p{L}\p{N}']+/u)
    .filter((w) => w.length >= 2 && !STOP.has(w));

const taskStems = (task: string) => new Set(words(task).map(stem));

/** The clauses of a line, lowercased, with the terminator their sentence had. */
function clauses(text: string): { body: string; raw: string; question: boolean; sentence: string }[] {
  const out: { body: string; raw: string; question: boolean; sentence: string }[] = [];
  const norm = text.replace(/\s+/g, " ").replace(/[’`]/g, "'");
  for (const m of norm.matchAll(/([^.!?…]+)([.!?…]*)/g)) {
    const question = m[2].includes("?");
    // Phrases that hold an "att" or an "om" that is no "if": keep them whole.
    const sentence = m[1].trim();
    const keep = sentence.replace(/kommer att/gi, "kommer_att").replace(/\bhand om\b/gi, "hand");
    for (const part of keep.split(/\s*[,:;–—]\s*|\s+att\s+/i)) {
      const raw = part.trim();
      if (raw) out.push({ body: raw.toLocaleLowerCase("sv"), raw, question, sentence: keep.toLocaleLowerCase("sv") });
    }
  }
  return out;
}

/** "ska jag …", "kan jag …", "tar jag …" at a clause's start: a question, even without "?". */
const SV_ASKS = /^(?:så )?(?:ska|kan|tar|fixar|skickar|bokar|gör|borde|får|måste) jag(?=$|\s)/;

/** A capitalised word before the "jag"/"I" of the promise: another person as subject. */
function namedSubject(raw: string, at: number): boolean {
  const before = raw.slice(0, at).trim().split(/\s+/).filter(Boolean);
  return before.some((w, i) => /^\p{Lu}/u.test(w) && !(i === 0 && /^(?:jag|i|det|den|dem|dom|de|detta|okej|ok|ja|bra|då|så)$/i.test(w)));
}

/**
 * A plain first-person promise to do this task, in Swedish or English ("jag bokar lokalen",
 * "lokalen bokar jag", "I'll book the room"). Conservative: one clause must be such a promise
 * with nothing that weakens it, and must carry the task's verb or object; a sentence with
 * reported speech, a "vi"/"we" or a question never counts.
 */
export function firstPersonPromise(text: string, task: string): boolean {
  const want = taskStems(task);
  if (!want.size) return false;
  for (const c of clauses(text)) {
    if (c.question || SV_ASKS.test(c.body) || REPORTED.test(c.sentence) || SHARED.test(c.sentence)) continue;
    const hit = (verb: string, at: number, en: boolean) => {
      if (namedSubject(c.raw, at)) return false;
      const rest = c.body.slice(at);
      if (en) return want.has(stem(verb));
      return words(rest).some((w) => want.has(stem(w)));
    };
    // A weakening word anywhere in the sentence ("om ingen annan vill, så tar jag det") counts.
    if (!SV_NOT.test(c.sentence)) {
      for (const p of SV_PATTERNS) {
        const m = p.exec(c.body);
        if (m && hit(m[1], m.index, false)) return true;
      }
    }
    if (!EN_NOT.test(c.sentence)) {
      const m = EN_PATTERN.exec(c.body);
      if (m && hit(m[1], m.index, true)) return true;
    }
  }
  return false;
}

/** A transcript line as the owner check reads it (lib/meetings/tick.ts SpokenLine). */
export interface OwnerLine {
  key: string;
  speaker: string;
  text: string;
  named: boolean;
  certain: boolean;
  personId: string | null;
}

/** A notes item as the owner check reads it (lib/notes/schema.ts NotesItem). */
export interface OwnerItem {
  id: string;
  section: string;
  text: string;
  owner?: string;
  carried?: boolean;
  copyOf?: string;
  sources?: string[];
}

export interface InferredOwner {
  id: string;
  owner: string;
  personId: string | null;
}

const isTask = (i: OwnerItem) => i.section === "action" && !i.copyOf && !i.id.endsWith("-t") && !i.carried;

/**
 * The owners the transcript makes certain, for tasks without one: the speaker of a source line
 * that promises this task in the first person, when that speaker is certain and the only one.
 */
export function inferOwners(items: OwnerItem[], lines: OwnerLine[]): InferredOwner[] {
  const byKey = new Map(lines.map((l) => [l.key, l]));
  const out: InferredOwner[] = [];
  for (const item of items) {
    if (!isTask(item) || item.owner?.trim() || !item.sources?.length) continue;
    const sources = item.sources.map((k) => byKey.get(k)).filter((l): l is OwnerLine => Boolean(l));
    const promises = sources.filter((l) => firstPersonPromise(l.text, item.text));
    if (!promises.length) continue;
    // Every promising line must be certain, and all of one person: else nobody.
    if (promises.some((l) => !l.certain || !l.named)) continue;
    const who = new Set(promises.map((l) => (l.personId ? `p:${l.personId}` : `n:${l.speaker.trim().toLocaleLowerCase("sv")}`)));
    if (who.size !== 1) continue;
    out.push({ id: item.id, owner: promises[0].speaker, personId: promises[0].personId });
  }
  return out;
}

/** The items with the inferred owners set (copies follow at render: expandCopies). */
export function withInferredOwners<T extends OwnerItem>(items: T[], lines: OwnerLine[]): { items: T[]; inferred: InferredOwner[] } {
  const inferred = inferOwners(items, lines);
  if (!inferred.length) return { items, inferred };
  const by = new Map(inferred.map((x) => [x.id, x.owner]));
  return { items: items.map((i) => (by.has(i.id) ? { ...i, owner: by.get(i.id)! } : i)), inferred };
}

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/** A note task's owner came from the owner's own words (0090), and nobody changed or locked it since. */
export const ownerFromSpeech = (n: { owner?: string | null; owner_inferred?: string | null; locked?: boolean | null }) =>
  !n.locked && !!n.owner?.trim() && !!n.owner_inferred?.trim() && oneLine(n.owner) === oneLine(n.owner_inferred);
