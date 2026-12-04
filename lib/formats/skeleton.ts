import { labelsMatch, normLabel } from "@/lib/agenda/scan";
import type { ItemRole } from "@/lib/db/types";
import type { FixedItem, FormatProfile } from "./schema";

// A format profile as the blocks of a new Doc (spec G8 / "Builder check — answers" 5): the
// fallback Doc when there is no agenda Doc, the Testmöte Doc (A13) and the Phase B preview. Pure;
// lib/docs/skeleton.ts turns the blocks into Docs requests.

export type SkeletonBlock =
  | { type: "title" | "heading" | "item" | "subitem" | "para"; text: string }
  | { type: "table"; rows: [string, string][] };

/** The topic item every skeleton carries (spec answer 5): collects topics that fit no fixed item. */
export const OTHER_TOPICS = "Övriga punkter";
/** A label that names the catch-all point ("Övrigt", "Övriga frågor", "Other business"), whole label only. */
const OTHER_LABEL = /^(?:övrigt|övriga (?:frågor|punkter|ärenden)|other|other (?:business|items|matters)|any other business|aob)$/;
export const isOtherLabel = (label: string): boolean => OTHER_LABEL.test(normLabel(label));

/**
 * The format's own catch-all point: an item labelled as one (any role), or the "other" item the
 * format keeps for it. In a learned format role "other" IS the catch-all (the learn step's rule,
 * learn-prompt.ts); a standard one also files "Föregående protokoll" and an årsmöte's reports under
 * "other", so there only the item keyed "other" or kept last stands in for it.
 */
export function isOtherPoint(item: { label: string; role: ItemRole; key?: string; position?: "last" }, kind?: FormatProfile["kind"]): boolean {
  if (isOtherLabel(item.label)) return true;
  return item.role === "other" && (kind === "learned" || item.key === "other" || item.position === "last");
}

/** The blank a signature line ends with. */
export const SIGNATURE_BLANK = "____________________";

export interface SkeletonItem {
  label: string;
  sub?: string[];
}

/**
 * The fixed items with the profile's required items (stadgar, Phase C) merged in: each required
 * item that matches no fixed label (`labelsMatch`, nor an earlier required item) becomes a
 * procedural item, inserted in order after the last procedural item that is not "last" (at the
 * top when there is none). Keys `req-<n>`, never one the profile already uses.
 */
export function mergeRequiredItems(profile: FormatProfile): FixedItem[] {
  const fixed = profile.fixedAgendaItems;
  const keys = new Set(fixed.map((i) => i.key));
  const added: FixedItem[] = [];
  for (const label of profile.requiredItems) {
    if ([...fixed, ...added].some((i) => labelsMatch(i.label, label))) continue;
    let n = added.length + 1;
    while (keys.has(`req-${n}`)) n++;
    keys.add(`req-${n}`);
    added.push({ key: `req-${n}`, label: label.trim(), role: "procedural" });
  }
  if (!added.length) return fixed;
  let at = -1;
  fixed.forEach((i, idx) => {
    if (i.role === "procedural" && i.position !== "last") at = idx;
  });
  return [...fixed.slice(0, at + 1), ...added, ...fixed.slice(at + 1)];
}

/**
 * Default items in Doc order: fixed items (required ones merged in, not "last"), the catch-all,
 * then the "last" ones. One catch-all per agenda: a format with its own ("Övrigt", "Övriga frågor")
 * gets no "Övriga punkter" beside it, and its own takes that place (after every other item, a
 * point added for the meeting included) unless the format keeps it among the "last" ones.
 */
function defaultItems(profile: FormatProfile): { label: string; role: ItemRole }[] {
  const fixed = mergeRequiredItems(profile);
  const own = fixed.find((i) => isOtherLabel(i.label)) ?? fixed.find((i) => isOtherPoint(i, profile.kind));
  const slot = own && own.position !== "last" ? own : own ? null : { label: OTHER_TOPICS, role: "topic" as const };
  return [
    ...fixed.filter((i) => i.position !== "last" && i !== own).map((i) => ({ label: i.label, role: i.role })),
    ...(slot ? [{ label: slot.label, role: slot.role }] : []),
    ...fixed.filter((i) => i.position === "last").map((i) => ({ label: i.label, role: i.role })),
  ];
}

export function skeletonBlocks(
  profile: FormatProfile,
  opts: { items?: SkeletonItem[]; filled?: Record<string, string> } = {},
): SkeletonBlock[] {
  const blocks: SkeletonBlock[] = [{ type: "title", text: profile.title }];
  // The org's own wording under the title and at the end (an uploaded template), as it wrote it.
  for (const text of profile.intro ?? []) blocks.push({ type: "para", text });
  if (profile.infoTable?.length) {
    blocks.push({ type: "table", rows: profile.infoTable.map((f) => [f, opts.filled?.[f] ?? ""] as [string, string]) });
  }
  // Always an agenda heading: the scan finds heading items only below one.
  blocks.push({ type: "heading", text: profile.agendaHeading ?? "Agenda" });
  const items: SkeletonItem[] = opts.items ?? defaultItems(profile).map((i) => ({ label: i.label }));
  items.forEach((item, i) => {
    const text = profile.numbering === "paragraph" ? `§${i + 1} ${item.label}` : item.label;
    blocks.push({ type: "item", text });
    for (const sub of item.sub ?? []) blocks.push({ type: "subitem", text: sub });
  });
  if (profile.tasksSection) blocks.push({ type: "heading", text: profile.tasksSection.label });
  if (profile.notesSection) blocks.push({ type: "heading", text: profile.notesSection.label });
  for (const text of profile.outro ?? []) blocks.push({ type: "para", text });
  for (const role of profile.signatures ?? []) blocks.push({ type: "para", text: `${role}: ${SIGNATURE_BLANK}` });
  return blocks;
}

/**
 * The default skeleton's agenda items with their anchor keys (`ag-<n>` in skeleton order), labels
 * and roles: the outline of a meeting whose document lives in Simon Says (PR D, no Doc to anchor),
 * the same items and keys a new Doc in this format would get.
 */
export function skeletonOutline(profile: FormatProfile): { key: string; label: string; role: ItemRole }[] {
  return defaultItems(profile).map((item, i) => ({ key: `ag-${i + 1}`, label: item.label, role: item.role }));
}

/** Roles of the default skeleton's items by anchor key (`ag-<n>` in skeleton order). */
export function rolesFromSkeleton(profile: FormatProfile): Record<string, ItemRole> {
  return Object.fromEntries(defaultItems(profile).map((item, i) => [`ag-${i + 1}`, item.role]));
}
