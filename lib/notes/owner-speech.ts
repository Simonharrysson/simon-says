// A task's owner from what was said (pure): when nobody was named for a task, the line it was
// said in (its source moment, 0069) may be its owner's own "jag skickar den" / "I'll send it".
// Only certain claims: the speaker of that line must be known for sure (a person's naming of the
// label, a confirmed name-round name, or the line's own voice at ≥ 85; SpokenLine.certain), and
// the line must be a plain first-person promise. Never from "vi", a question, a negation, a
// past tense, an opinion, a maybe or an "if"; never when the sources point at two people.
// Applied in code at the meeting's end (lib/notes/owners.ts), never in the notes prompt.

const SV_VERBS =
  "tar|fixar|skickar|bokar|ordnar|gör|kollar|mejlar|mailar|ringer|sköter|skriver|lägger|sätter|bjuder|kontaktar|beställer|köper|förbereder|delar|uppdaterar|sammanställer|frågar|löser|planerar|skapar|kallar|meddelar|svarar|startar|hämtar|ansvarar|håller|hör";
const SV_INF =
  "ta|fixa|skicka|boka|ordna|göra|kolla|mejla|maila|ringa|sköta|skriva|lägga|sätta|bjuda|kontakta|beställa|köpa|förbereda|dela|uppdatera|sammanställa|fråga|lösa|planera|skapa|kalla|meddela|svara|starta|hämta|ansvara|hålla|höra";
const OBJ = "det|den|dem|dom|de|detta|det där|den där|dom där";

const SV_PATTERNS = [
  // "jag skickar länken", "jag tar det", "jag ansvarar för …"
  new RegExp(`(?:^|[\\s,])jag (?:${SV_VERBS})\\b`),
  // "jag ska boka", "jag kan ta det", "jag kommer att skicka", "jag ska ta och fixa"
  new RegExp(`(?:^|[\\s,])jag (?:ska|kan|kommer att|tänker) (?:ta och )?(?:${SV_INF})\\b`),
  // "det tar jag", "den fixar jag", "det kan jag ta", "det ska jag göra"
  new RegExp(`(?:^|[\\s,])(?:${OBJ}) (?:${SV_VERBS}) jag\\b`),
  new RegExp(`(?:^|[\\s,])(?:${OBJ}) (?:ska|kan) jag (?:ta och )?(?:${SV_INF})\\b`),
];

const EN_PATTERNS = [
  // "I'll send it", "I will book", "I'm going to call", "I can take that", "I'm on it", "leave it to me"
  /(?:^|[\s,])i(?:'ll| will| am going to|'m going to| am gonna|'m gonna| can| take care of| am on it|'m on it)\b/,
  /(?:^|[\s,])leave (?:it|that|this) (?:to|with) me\b/,
];

/** Words that make a promise uncertain or not one: negation, maybe, if, would, past or opinion. */
const SV_NOT = /(?:^|[\s,])(?:inte|aldrig|ej|icke|kanske|nog|om|ifall|skulle|borde|möjligen|eventuellt|kunde|tror|tycker|tyckte|trodde|har|hade|var|vet|vill)(?=$|[\s,.])/;
const EN_NOT = /(?:^|[\s,])(?:not|never|maybe|might|could|would|should|if|perhaps|probably|unless|think|thought|guess|had|have|was|did|wish)(?=$|[\s,.])|n't\b/;
/** Shared or someone else's: "jag och Erik", "me and Anna", "vi", "we", "du", "you". */
const SHARED = /(?:^|[\s,])(?:vi|oss|du|ni|we|us|you|jag och|och jag|me and|and i)(?=$|[\s,.])/;

/** One sentence of a line, lowercased, with the terminator it had. */
function sentences(text: string): { body: string; question: boolean }[] {
  const out: { body: string; question: boolean }[] = [];
  const re = /([^.!?…]+)([.!?…]*)/g;
  for (const m of text.replace(/\s+/g, " ").matchAll(re)) {
    const body = m[1].trim().toLocaleLowerCase("sv").replace(/[’`]/g, "'");
    if (body) out.push({ body, question: m[2].includes("?") });
  }
  return out;
}

/** "ska jag …", "kan jag …", "tar jag …" at a sentence's start: a question, even without "?". */
const SV_ASKS = new RegExp(`^(?:så )?(?:ska|kan|tar|fixar|skickar|bokar|gör|borde|får|måste) jag\\b`);

/**
 * A plain first-person promise to do something, in Swedish or English ("jag skickar länken",
 * "det tar jag", "I'll book it"). Conservative: one sentence must be such a promise with nothing
 * that weakens it; a line with "vi"/"we" or another person in that sentence never counts.
 */
export function firstPersonPromise(text: string): boolean {
  for (const s of sentences(text)) {
    if (s.question || SV_ASKS.test(s.body)) continue;
    // "ta hand om" is a phrase, not an "if".
    const body = s.body.replace(/\bhand om\b/g, "hand");
    if (SHARED.test(body)) continue;
    const sv = SV_PATTERNS.some((p) => p.test(body)) && !SV_NOT.test(body);
    const en = EN_PATTERNS.some((p) => p.test(body)) && !EN_NOT.test(body);
    if (sv || en) return true;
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

/** A note row as the owner check reads it. */
export interface OwnerRow {
  id: string;
  section: string;
  kind?: string | null;
  owner: string | null;
  locked?: boolean | null;
  deleted_by_human?: boolean | null;
  carried_from_id?: string | null;
  copy_of?: string | null;
  source_segment_ids?: string[] | null;
}

export interface InferredOwner {
  /** The task and its tasks-table copies (`<id>-t`, copy_of) still without an owner. */
  ids: string[];
  owner: string;
  personId: string | null;
}

const isCopy = (r: OwnerRow) => Boolean(r.copy_of) || r.id.endsWith("-t");
const isTask = (r: OwnerRow) => (r.kind === "task" || (r.kind == null && r.section === "action")) && !isCopy(r);
/** Still nobody's, and still ours to fill: never one a person locked, deleted or carried over. */
const open = (r: OwnerRow) => !r.owner?.trim() && !r.locked && !r.deleted_by_human && r.carried_from_id == null;

/**
 * The owners the transcript makes certain, for tasks without one: the speaker of a source line
 * that is a first-person promise, when that speaker is certain and the only one.
 */
export function inferOwners(rows: OwnerRow[], lines: OwnerLine[]): InferredOwner[] {
  const byKey = new Map(lines.map((l) => [l.key, l]));
  const out: InferredOwner[] = [];
  for (const row of rows) {
    if (!isTask(row) || !open(row) || !row.source_segment_ids?.length) continue;
    const sources = row.source_segment_ids.map((k) => byKey.get(k)).filter((l): l is OwnerLine => Boolean(l));
    const promises = sources.filter((l) => firstPersonPromise(l.text));
    if (!promises.length) continue;
    // Every promising line must be certain, and all of one person: else nobody.
    if (promises.some((l) => !l.certain || !l.named)) continue;
    const who = new Set(promises.map((l) => (l.personId ? `p:${l.personId}` : `n:${l.speaker.trim().toLocaleLowerCase("sv")}`)));
    if (who.size !== 1) continue;
    const copies = rows.filter((c) => isCopy(c) && (c.copy_of ?? c.id.slice(0, -2)) === row.id && open(c));
    out.push({ ids: [row.id, ...copies.map((c) => c.id)], owner: promises[0].speaker, personId: promises[0].personId });
  }
  return out;
}
