import { z } from "zod";
import type { ItemRole } from "@/lib/db/types";

export type FormatKind = "veckomote" | "styrelseprotokoll" | "enkel" | "learned" | "arsmote" | "tom";

export interface FixedItem {
  key: string;
  label: string;
  role: ItemRole;
  position?: "last";
}

/** The format profile JSON stored in `format_profiles.profile` (spec "Format profile"). */
export interface FormatProfile {
  kind: FormatKind;
  title: string;
  infoTable: string[] | null;
  agendaHeading: string | null;
  fixedAgendaItems: FixedItem[];
  numbering: "numbered" | "paragraph" | "none";
  tasksSection: { label: string; groupBy: "role" | "person" } | null;
  notesSection: { label: string } | null;
  decisionPrefix: string;
  taskStyle: "role-first";
  tone: "full-sentences";
  signatures: string[] | null;
  requiredItems: string[];
  /** The org's own standing lines under the title (an uploaded template, 0093), written into every meeting. */
  intro?: string[];
  /** The org's own standing lines at the end, before the signatures (an uploaded template). */
  outro?: string[];
  /** Optional display name an admin gave the format (learned ones default to "Ert format (inlärt <datum>)"). */
  name?: string;
}

const label = z.string().trim().min(1).max(80);

/** A check-in round's label ("Må-runda", "Incheckning", "Check-in", "Hur mår vi?"). */
const CHECKIN_LABEL = /^\s*(?:\d+[.)]\s*|§\s*\d+\s*)?(?:må[\s-]?runda|måenderunda|mående|incheckning(?:srunda)?|check[\s-]?in(?:[\s-]?runda)?|hur mår (?:vi|ni|alla))\b/i;
export const isCheckinItem = (item: unknown): boolean => {
  if (!item || typeof item !== "object") return false;
  const i = item as { role?: unknown; label?: unknown; key?: unknown };
  return i.role === "checkin" || i.key === "checkin" || (typeof i.label === "string" && CHECKIN_LABEL.test(i.label));
};

// The Må-runda (check-in round) is removed everywhere (Simon, 2026-12). A profile saved before (a
// learned format, a template, a version of a standard one) may still list a check-in item (role
// "checkin", or a label such as "Må-runda") and a `hideCheckin` key: the item is DROPPED whenever a
// profile is read or saved, so no preview, Doc or meeting ever shows one again, and the unknown
// key is stripped by zod. A leftover "checkin" role on any other item reads as "procedural".
const role = z.preprocess((v) => (v === "checkin" ? "procedural" : v), z.enum(["procedural", "followup", "other", "topic"]));

const fixedItem = z.object({
  key: z.string().trim().min(1).max(40),
  label,
  role,
  position: z.literal("last").optional(),
});

export const FormatProfileSchema = z
  .object({
    kind: z.enum(["veckomote", "styrelseprotokoll", "enkel", "learned", "arsmote", "tom"]),
    title: label,
    infoTable: z.array(label).max(8).nullable(),
    agendaHeading: label.nullable(),
    fixedAgendaItems: z.preprocess((v) => (Array.isArray(v) ? v.filter((i) => !isCheckinItem(i)) : v), z.array(fixedItem).max(20)),
    numbering: z.enum(["numbered", "paragraph", "none"]),
    tasksSection: z.object({ label, groupBy: z.enum(["role", "person"]) }).nullable(),
    notesSection: z.object({ label }).nullable(),
    decisionPrefix: z.string().trim().min(1).max(80),
    taskStyle: z.literal("role-first"),
    tone: z.literal("full-sentences"),
    signatures: z.array(label).max(8).nullable(),
    requiredItems: z.preprocess((v) => (Array.isArray(v) ? v.filter((l) => !isCheckinItem({ label: l })) : v), z.array(label).max(15)),
    name: z.string().trim().min(1).max(60).optional(),
    intro: z.array(z.string().trim().min(1).max(300)).max(6).optional(),
    outro: z.array(z.string().trim().min(1).max(300)).max(6).optional(),
  })
  .superRefine((p, ctx) => {
    const keys = new Set<string>();
    for (const item of p.fixedAgendaItems) {
      if (keys.has(item.key)) ctx.addIssue({ code: "custom", message: `duplicate key ${item.key}`, path: ["fixedAgendaItems"] });
      keys.add(item.key);
    }
    if (p.fixedAgendaItems.filter((i) => i.role === "followup").length > 1) {
      ctx.addIssue({ code: "custom", message: "more than one followup item", path: ["fixedAgendaItems"] });
    }
  });

/** Validates untrusted JSON (DB row, Claude output). Null when it is not a valid profile. */
export function parseProfile(json: unknown): FormatProfile | null {
  const r = FormatProfileSchema.safeParse(json);
  return r.success ? (r.data as FormatProfile) : null;
}
