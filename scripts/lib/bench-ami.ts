// AMI Meeting Corpus (CC BY 4.0, docs/bench-attribution.md) → the bench's transcript fixtures and
// coarse gold. Reads the NXT XML of the manual annotations (ami_public_manual_1.6.2) by hand: the
// word files (words/<meeting>.<agent>.words.xml), their segments (segments/…segments.xml), the
// speakers' roles (corpusResources/meetings.xml) and the abstractive summaries
// (abstractive/<meeting>.abssumm.xml: <actions>, <decisions>, <problems>). Pure (strings in,
// objects out), unit-tested in bench.test.ts; scripts/bench-ami.ts does the file I/O.
//
// Audio (a later stage): the corpus' Mix-Headset WAVs can be sent through the live transcription
// path instead of these manual words, to measure the engine on real ASR output. Not done here;
// see AUDIO_STAGE below.

import type { Line } from "./notes-run";
import type { Gold, GoldItem } from "./bench-gold";

export const ROLE_NAMES: Record<string, string> = {
  PM: "Project Manager",
  ID: "Industrial Designer",
  UI: "User Interface Designer",
  ME: "Marketing Expert",
};

/** AMI has no recorder; the bench treats the Project Manager (who runs the meetings) as "me". */
export const AMI_ME_ROLE = "PM";

/**
 * Not implemented in this stage: transcribe `audio/<meeting>.Mix-Headset.wav` with the app's
 * speech-to-text (the ElevenLabs realtime path, or a batch call with diarization), then write the
 * same fixture format with the ASR speakers (S1-speaker_n) and map them to the AMI agents by
 * overlap with the manual segments, so the same gold applies. Cost and the STT choice are a
 * separate decision.
 */
export const AUDIO_STAGE = "not implemented: text-only (manual words) for now";

const decode = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, "&");

const attr = (tag: string, name: string): string | undefined => {
  const m = tag.match(new RegExp(`(?:^|\\s)${name.replace(":", "\\:")}="([^"]*)"`));
  return m ? decode(m[1]) : undefined;
};

export interface Word {
  id: string;
  start: number | null;
  text: string;
  punc: boolean;
}

/** The words of one agent, in file order; vocal sounds, gaps and disfluency markers are dropped (index kept by id). */
export function parseWords(xml: string): { order: string[]; words: Map<string, Word> } {
  const order: string[] = [];
  const words = new Map<string, Word>();
  const re = /<(w|vocalsound|disfmarker|gap|comment|nonvocalsound|pause)\b([^>]*?)(\/>|>([\s\S]*?)<\/\1>)/g;
  for (const m of xml.matchAll(re)) {
    const id = attr(m[2], "nite:id");
    if (!id) continue;
    order.push(id);
    if (m[1] !== "w") continue;
    const start = attr(m[2], "starttime");
    words.set(id, { id, start: start !== undefined && start !== "" ? Number(start) : null, text: decode((m[4] ?? "").trim()), punc: attr(m[2], "punc") === "true" });
  }
  return { order, words };
}

/** Each segment's start (s) and the word id range it spans. */
export function parseSegments(xml: string): { start: number; from: string; to: string }[] {
  const out: { start: number; from: string; to: string }[] = [];
  const re = /<segment\b([^>]*)>([\s\S]*?)<\/segment>/g;
  for (const m of xml.matchAll(re)) {
    const href = m[2].match(/href="[^"#]*#id\(([^)]+)\)(?:\.\.id\(([^)]+)\))?"/);
    if (!href) continue;
    out.push({ start: Number(attr(m[1], "transcriber_start") ?? "0"), from: href[1], to: href[2] ?? href[1] });
  }
  return out;
}

/** Words joined as text: punctuation sticks to the word before it. */
export function joinWords(ws: Word[]): string {
  let s = "";
  for (const w of ws) {
    if (!w.text) continue;
    s += w.punc || !s ? w.text : ` ${w.text}`;
  }
  return s.replace(/\s+/g, " ").trim();
}

/** One agent's transcript lines (one per segment with words). */
export function agentLines(agent: string, wordsXml: string, segmentsXml: string): Line[] {
  const { order, words } = parseWords(wordsXml);
  const index = new Map(order.map((id, i) => [id, i]));
  const lines: Line[] = [];
  for (const seg of parseSegments(segmentsXml)) {
    const a = index.get(seg.from);
    const b = index.get(seg.to);
    if (a === undefined || b === undefined) continue;
    const ws = order.slice(a, b + 1).flatMap((id) => (words.has(id) ? [words.get(id)!] : []));
    const text = joinWords(ws);
    // Only punctuation or nothing: no line.
    if (!/[\p{L}\p{N}]/u.test(text)) continue;
    const first = ws.find((w) => w.start !== null)?.start ?? seg.start;
    lines.push({ speaker: agent, startMs: Math.round(Math.min(first, seg.start || first) * 1000), text });
  }
  return lines;
}

/** Agent letter → role code (PM, ID, UI, ME) for one meeting, from corpusResources/meetings.xml. */
export function meetingRoles(meetingsXml: string, meeting: string): Record<string, string> {
  const block = meetingsXml.match(new RegExp(`<meeting\\b[^>]*observation="${meeting}"[^>]*>([\\s\\S]*?)</meeting>`));
  if (!block) throw new Error(`meeting ${meeting} not in meetings.xml`);
  const roles: Record<string, string> = {};
  for (const m of block[1].matchAll(/<speaker\b([^>]*)\/?>/g)) {
    const agent = attr(m[1], "nxt_agent");
    const role = attr(m[1], "role");
    if (agent && role) roles[agent] = role;
  }
  return roles;
}

/** The sentences of one section (<actions>, <decisions>, <problems>) of an abstractive summary; "NA" dropped. */
export function summarySentences(abssummXml: string, section: "actions" | "decisions" | "problems" | "abstract"): string[] {
  const block = abssummXml.match(new RegExp(`<${section}\\b[^>]*>([\\s\\S]*?)</${section}>`));
  if (!block) return [];
  return [...block[1].matchAll(/<sentence\b[^>]*>([\s\S]*?)<\/sentence>/g)]
    .map((m) => decode(m[1]).replace(/\s+/g, " ").trim())
    .filter((s) => s && !/^n\/?a\.?$/i.test(s));
}

const ROLE_PATTERNS: [string, RegExp][] = [
  ["PM", /\bproject manager\b/i],
  ["ID", /\bindustrial design(?:er)?\b/i],
  ["UI", /\buser interface(?: design(?:er)?)?\b|\bUI designer\b/i],
  ["ME", /\bmarketing expert\b|\bthe marketing (?:person|manager)\b/i],
];

/**
 * The owner of an AMI action sentence: the one role it names as the subject ("The Marketing
 * Expert will …"). Null when it names none, several, or the group ("The group will …", "All
 * members will …").
 */
export function actionOwnerRole(sentence: string): string | null {
  if (/^\s*(the group|the team|all members|everyone|they|all)\b/i.test(sentence)) return null;
  const hits = ROLE_PATTERNS.filter(([, re]) => re.test(sentence)).map(([r]) => r);
  return hits.length === 1 ? hits[0] : null;
}

/**
 * Coarse gold from the abstractive summary: actions → commitments (owner from the role named;
 * the Project Manager's are "mine"), decisions → decision, problems → open_question.
 */
export function amiGold(meeting: string, abssummXml: string): Gold {
  const items: GoldItem[] = [];
  summarySentences(abssummXml, "actions").forEach((s, i) => {
    const role = actionOwnerRole(s);
    items.push({
      id: `A${i + 1}`,
      category: role === AMI_ME_ROLE ? "my_commitment" : "other_commitment",
      text: s,
      owner: role ? ROLE_NAMES[role] : null,
    });
  });
  summarySentences(abssummXml, "decisions").forEach((s, i) => items.push({ id: `D${i + 1}`, category: "decision", text: s }));
  summarySentences(abssummXml, "problems").forEach((s, i) => items.push({ id: `P${i + 1}`, category: "open_question", text: s }));
  return {
    meeting,
    source: "ami",
    status: "coarse",
    me: ROLE_NAMES[AMI_ME_ROLE],
    notes:
      "From AMI's abstractive summaries: actions → commitments (owner from the role named; 'the group' has none), decisions → decision, " +
      "problems → open_question. One annotator, written as a summary, not per utterance: several decisions are often one sentence, " +
      "small agreed tasks are missing, and 'problems' are issues rather than questions. No suggestions and no dates are labelled, so " +
      "suggestion→task cannot occur here and precision is a lower bound.",
    items,
  };
}

/** The bench's expected file for an AMI meeting (speaker names = role names; the PM is the recorder). */
export function amiExpected(meeting: string, roles: Record<string, string>) {
  const speakerNames = Object.fromEntries(Object.entries(roles).map(([agent, role]) => [agent, ROLE_NAMES[role] ?? role]));
  return {
    source: `AMI Meeting Corpus ${meeting} (CC BY 4.0), manual word transcript. Scenario: a design team plans a remote control.`,
    orgName: "Real Reactions",
    speakerNames,
    languages: ["en"],
    people: Object.values(speakerNames).map((name) => ({ name, role: null })),
  };
}
