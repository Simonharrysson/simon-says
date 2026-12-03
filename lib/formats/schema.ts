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
// The Må-runda (check-in round) was removed (2026-12). A profile saved before may still have a
// "checkin" item (and a `hideCheckin` key): the item is read as a plain "procedural" item, which
// is what every format without hiding (the default) already stored per meeting, and the unknown
// `hideCheckin` key is stripped by zod. Nothing else treats that item specially.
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
    fixedAgendaItems: z.array(fixedItem).max(20),
    numbering: z.enum(["numbered", "paragraph", "none"]),
    tasksSection: z.object({ label, groupBy: z.enum(["role", "person"]) }).nullable(),
    notesSection: z.object({ label }).nullable(),
    decisionPrefix: z.string().trim().min(1).max(80),
    taskStyle: z.literal("role-first"),
    tone: z.literal("full-sentences"),
    signatures: z.array(label).max(8).nullable(),
    requiredItems: z.array(label).max(15),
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
