import "server-only";
import type { NotesClient, NotesUsage } from "@/lib/notes/engine";
import { oneShot } from "@/lib/notes/oneshot";
import { BRIEF_JSON_SCHEMA, BRIEF_SYSTEM_PROMPT, BriefAnswerSchema, buildBriefUserText, finalizeBriefs, type BriefAnswer, type BriefContext } from "./briefs-input";
import type { Brief, HistoryMeeting } from "./types";

// Briefs (0082): ONE call over the viewer's history (imported notes + own meetings), oldest first.
// The rules are in the prompt and enforced again in code (finalizeBriefs). The caller stores the
// result for that viewer only.

export type BriefsResult =
  | { ok: true; briefs: Brief[]; answer: BriefAnswer; usage: NotesUsage }
  | { ok: false; error: "spend" | "refusal" | "malformed" | "empty" | "error"; usage: NotesUsage | null };

export async function buildBriefs(
  input: { orgId: string | null; history: HistoryMeeting[]; context: BriefContext },
  opts: { client?: NotesClient; checkSpend?: boolean } = {},
): Promise<BriefsResult> {
  try {
    if (!input.history.length) return { ok: false, error: "empty", usage: null };
    const res = await oneShot({
      label: "history briefs",
      system: BRIEF_SYSTEM_PROMPT,
      user: buildBriefUserText(input.history, input.context),
      jsonSchema: BRIEF_JSON_SCHEMA,
      schema: BriefAnswerSchema,
      maxTokens: 24_000,
      timeoutMs: 200_000,
      orgId: input.orgId,
      client: opts.client,
      checkSpend: opts.checkSpend,
    });
    if (!res.ok) {
      if (res.reason === "spend") return { ok: false, error: "spend", usage: null };
      if (res.reason === "malformed") return { ok: false, error: "malformed", usage: res.usage };
      if (res.reason === "stop_reason") return { ok: false, error: res.detail === "refusal" ? "refusal" : "error", usage: res.usage };
      return { ok: false, error: "error", usage: res.usage };
    }
    return { ok: true, briefs: finalizeBriefs(res.value, input.history), answer: res.value, usage: res.usage };
  } catch (e) {
    console.error(`history briefs: ${(e as Error).message}`.slice(0, 200));
    return { ok: false, error: "error", usage: null };
  }
}
