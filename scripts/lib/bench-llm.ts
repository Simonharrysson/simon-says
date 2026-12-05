// One cheap structured call for the bench (judge, gold drafts): the app's one-shot request shape
// (lib/notes/oneshot.ts) on Haiku, priced by the engine's price table, without the app's spend
// gate (the bench has its own ledger). Server-side: run under --conditions=react-server.

import Anthropic from "@anthropic-ai/sdk";
import type { BetaMessage } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { z } from "zod";
import { messageUsage, type NotesUsage } from "@/lib/notes/engine";
import { buildOneShotRequest, CHEAP_MODEL } from "@/lib/notes/oneshot";
import { apiKey } from "./notes-run";

let sdk: Anthropic | null = null;

export async function cheapCall<T>(opts: {
  system: string;
  user: string;
  jsonSchema: Record<string, unknown>;
  schema: z.ZodType<T>;
  maxTokens?: number;
  effort?: "low" | "medium" | "high";
  /** Sees the usage before anything else (the ledger): a failed call costs tokens too. */
  onUsage: (u: NotesUsage) => void;
}): Promise<T> {
  sdk ??= new Anthropic({ apiKey: apiKey(), timeout: 180_000, maxRetries: 2 });
  const body = buildOneShotRequest({ system: opts.system, user: opts.user, jsonSchema: opts.jsonSchema, maxTokens: opts.maxTokens ?? 8000, effort: opts.effort ?? "low", model: CHEAP_MODEL });
  const msg = (await sdk.beta.messages.stream(body).finalMessage()) as BetaMessage;
  opts.onUsage(messageUsage(msg.usage, msg.model ?? CHEAP_MODEL));
  if (msg.stop_reason !== "end_turn") throw new Error(`cheap call: stop_reason ${msg.stop_reason}`);
  const text = msg.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
  const parsed = opts.schema.safeParse(JSON.parse(text));
  if (!parsed.success) throw new Error("cheap call: malformed output");
  return parsed.data;
}
