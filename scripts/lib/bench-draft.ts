// Draft gold labels for a meeting with a cheap model (scripts/bench-private.ts draft), for a person
// to review in the sheet. Generic prompt: no meeting content lives here. Pure apart from the types.

import { z } from "zod";
import { isUserOwner } from "@/lib/privat/owner";
import { CATEGORIES, type Category, type Gold, type GoldItem } from "./bench-gold";
import { mmss, type Line } from "./notes-run";

export const DRAFT_VERSION = "bench-draft-v1";

export const DRAFT_SYSTEM = `You label what really came out of a meeting, from its transcript, for a test of a note-taking tool.
The tool must write down ONLY real commitments. Your labels are the reference it is measured against, so be strict and literal.

Categories:
- my_commitment: the recording user (named in <recorder>) clearly takes on a piece of work ("I'll send it Friday", "ja, det gör jag").
- other_commitment: someone else clearly takes on a piece of work. Owner = that person.
- decision: the group settles something that changes plans (a date set, an option chosen, something dropped). Not a repeat of an old decision, not an opinion.
- suggestion: someone proposes work or an idea, but nobody clearly agrees to do it: "you could…", "maybe we should…", "vi borde…", answered with "maybe", "we'll see", silence, a change of topic, a polite no, or a hedge ("no promises"). THIS IS THE MOST IMPORTANT CATEGORY: a proposal the recorder did not clearly accept is a suggestion, never a commitment, even if it was addressed to them.
- open_question: a question raised and NOT settled, left for later.
- date: a date or deadline worth keeping that is not itself a task ("applications close 15 Jan").

Rules:
- A suggestion that the person then clearly accepts ("yes, I'll do that") is a commitment, not a suggestion.
- Work done during the meeting itself is nothing.
- Presentations, status reports, feedback and small talk are nothing.
- owner: the person's name as in <speakers> (commitments only). due: the deadline or date as said, else omit.
- claude_can_start (commitments only): true when the work is something an AI assistant could begin: research, a summary, a first draft, a comparison, an outline. False for calls, meetings, physical tasks, sending something already made, decisions.
- at: the mm:ss where it was said. quote: the deciding words, at most 25 words, verbatim.
- Write text in the meeting's language, one short line.
- When unsure whether something is a commitment or a suggestion, choose suggestion.
Answer with JSON only.`;

export const DRAFT_SCHEMA = {
  type: "object",
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          category: { type: "string", enum: [...CATEGORIES] },
          text: { type: "string" },
          owner: { type: "string" },
          due: { type: "string" },
          claude_can_start: { type: "boolean" },
          at: { type: "string" },
          quote: { type: "string" },
        },
        required: ["category", "text", "at", "quote"],
        additionalProperties: false,
      },
    },
  },
  required: ["items"],
  additionalProperties: false,
} as const;

export const DraftOutput = z.object({
  items: z.array(
    z.object({
      category: z.enum(CATEGORIES),
      text: z.string(),
      owner: z.string().optional(),
      due: z.string().optional(),
      claude_can_start: z.boolean().optional(),
      at: z.string(),
      quote: z.string(),
    }),
  ),
});
export type DraftOutput = z.infer<typeof DraftOutput>;

export function draftUser(lines: Line[], speakerNames: Record<string, string>, me: string): string {
  const name = (s: string) => speakerNames[s] ?? s;
  return [
    `<recorder>${me}</recorder>`,
    `<speakers>${[...new Set(lines.map((l) => name(l.speaker)))].join(", ")}</speakers>`,
    "<transcript>",
    ...lines.map((l) => `[${mmss(l.startMs)}] ${name(l.speaker)}: ${l.text}`),
    "</transcript>",
  ].join("\n");
}

const toMs = (at: string): number | undefined => {
  const m = at.match(/^(\d+):(\d{2})(?::(\d{2}))?$/);
  if (!m) return undefined;
  return m[3] ? (Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 1000 : (Number(m[1]) * 60 + Number(m[2])) * 1000;
};

/** The model's labels as a draft gold. Owner/due/claude_can_start only where the category takes them. */
export function draftGold(meeting: string, me: string, out: DraftOutput): Gold {
  const items: GoldItem[] = out.items.map((x, i) => {
    const commitment = x.category === "my_commitment" || x.category === "other_commitment";
    // A commitment's side follows its owner (as the scoring decides "mine"); no owner on "mine" is the recorder.
    const owner = commitment ? x.owner?.trim() || (x.category === "my_commitment" ? me : null) : null;
    const category: Category = commitment ? (isUserOwner(owner, me) ? "my_commitment" : "other_commitment") : x.category;
    return {
      id: `G${i + 1}`,
      category,
      text: x.text.trim(),
      ...(commitment ? { owner, claude_can_start: x.claude_can_start === true } : {}),
      ...(commitment || x.category === "date" ? { due: x.due?.trim() || null } : {}),
      ...(toMs(x.at) !== undefined ? { atMs: toMs(x.at) } : {}),
      quote: x.quote.trim(),
    };
  });
  return {
    meeting,
    source: "private",
    status: "draft – unreviewed",
    me,
    notes: `Drafted by ${DRAFT_VERSION} with a cheap model; not reviewed by a person yet.`,
    items,
  };
}
