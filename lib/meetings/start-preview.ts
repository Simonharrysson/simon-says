import { SECTIONS } from "@/lib/docs/sections";
import type { NoteSection } from "@/lib/db/types";
import type { FormatProfile } from "@/lib/formats/schema";
import { skeletonBlocks, type SkeletonItem } from "@/lib/formats/skeleton";
import { ENKEL, type StandardKind } from "@/lib/formats/standard";

// The Nästa möte card's preview of the Doc "Starta mötet" will create, before it is created. Built
// from the same sources the Doc writer uses, so it can't say something the Doc won't:
// - a format (Veckomöte, Styrelseprotokoll, a learned one, a prepared agenda): `skeletonBlocks`,
//   exactly what `createFormatDoc` / Förbered möte write (lib/formats/skeleton.ts), with the
//   Datum and Tid cells the start fills (lib/agenda/anchor.ts);
// - Standard (Enkel): the v1 notes tab's headings (`SECTIONS`, lib/docs/sections.ts), what
//   `createMeetingDoc` writes, each with a quiet placeholder of the line the notes put there.
// Pure and free of Google clients: the card renders it on the server, the design gallery in the
// browser.

/** The marks the notes writer puts in front of a decision and a task (lib/docs/notes.ts formatItem). */
export const DECISION_MARK = "✓";
export const TASK_MARK = "☐";

export type PreviewBlock =
  /** The Doc's own title line (a format's H1, e.g. "Mötesprotokoll"). */
  | { type: "title"; text: string }
  | { type: "heading"; text: string }
  /** An info-table row: label and the value the start writes ("" = stays empty). */
  | { type: "field"; label: string; value: string }
  /** An agenda item (numbered 1., 2. … when the format numbers them; § is in the text). */
  | { type: "item"; text: string; number: number | null }
  | { type: "subitem"; text: string }
  /** A line the notes will write: a quiet bar, with the mark it will carry. `width` in %. */
  | { type: "placeholder"; mark: typeof DECISION_MARK | typeof TASK_MARK | null; width: number }
  | { type: "para"; text: string };

/** How the start screen is told which template to use (StartOptions: formatProfileId / formatKind). */
export type TemplateStart = { formatProfileId: string } | { formatKind: StandardKind };

/**
 * One choice on the card. A list, so more templates (each learned from one uploaded protocol) slot
 * in later as more `f-<format_profiles id>` entries.
 */
export interface StartTemplate {
  /** "standard", "k-<standard kind>" or "f-<format_profiles id>". */
  key: string;
  name: string;
  start: TemplateStart;
  profile: FormatProfile;
}

/** Standard: the v1 Doc (Enkel), the built-in default. */
export const STANDARD_KEY = "standard";

/** The `?mall=` value for the start screen. */
export function templateParam(t: Pick<StartTemplate, "start">): string {
  return "formatProfileId" in t.start ? `f-${t.start.formatProfileId}` : `k-${t.start.formatKind}`;
}

/** Placeholder widths: varied, so the page reads as text, never random (no hydration mismatch). */
const WIDTHS = [72, 54, 64, 46, 58];

/** What each v1 section will hold, as the notes write it. */
function sectionPlaceholder(section: NoteSection, i: number): PreviewBlock {
  const width = WIDTHS[i % WIDTHS.length];
  if (section === "decision") return { type: "placeholder", mark: DECISION_MARK, width };
  if (section === "action") return { type: "placeholder", mark: TASK_MARK, width };
  return { type: "placeholder", mark: null, width };
}

export interface PreviewInput {
  profile: FormatProfile;
  /** A prepared agenda's items (on), in order; absent: the format's default items. */
  items?: SkeletonItem[];
  /** Swedish local `YYYY-MM-DD` the meeting is on. */
  date: string;
  /** `HH:MM` when known. */
  time?: string | null;
}

/** The new Doc's blocks, as the card shows them. */
export function previewBlocks(input: PreviewInput): PreviewBlock[] {
  const { profile } = input;
  if (profile.kind === ENKEL.kind) {
    return SECTIONS.flatMap((s, i) => [{ type: "heading", text: s.title } as PreviewBlock, sectionPlaceholder(s.section, i)]);
  }
  // The start fills the empty Datum and Tid cells (anchorAgenda); Närvarande only from voices heard.
  const filled: Record<string, string> = { Datum: input.date, Tid: input.time?.slice(0, 5) ?? "" };
  const blocks = skeletonBlocks(profile, { items: input.items });
  const out: PreviewBlock[] = [];
  let n = 0;
  for (const b of blocks) {
    switch (b.type) {
      case "title":
        out.push({ type: "title", text: b.text });
        break;
      case "table":
        for (const [label] of b.rows) out.push({ type: "field", label, value: filled[label] ?? "" });
        break;
      case "heading":
        out.push({ type: "heading", text: b.text });
        break;
      case "item":
        n++;
        out.push({ type: "item", text: b.text, number: profile.numbering === "numbered" ? n : null });
        break;
      case "subitem":
        out.push({ type: "subitem", text: b.text });
        break;
      case "para":
        out.push({ type: "para", text: b.text });
        break;
    }
  }
  return out;
}

/**
 * The card's templates: Standard first, then the förening's own format (its default, when that is
 * not Enkel), then its learned formats (newest first). Keys are unique.
 */
export function startTemplates(input: {
  standardName: string;
  /** The förening's default format (`orgDefaultFormat`) and its display name. */
  def: { id: string | null; profile: FormatProfile; name: string };
  /** Learned (or other custom) formats with their profiles, newest first. */
  learned?: { id: string; profile: FormatProfile; name: string }[];
}): StartTemplate[] {
  const out: StartTemplate[] = [{ key: STANDARD_KEY, name: input.standardName, start: { formatKind: "enkel" }, profile: ENKEL }];
  const { def } = input;
  if (def.profile.kind !== ENKEL.kind) {
    const start: TemplateStart = def.id ? { formatProfileId: def.id } : { formatKind: def.profile.kind as StandardKind };
    out.push({ key: templateParam({ start }), name: def.name, start, profile: def.profile });
  }
  for (const l of input.learned ?? []) {
    const key = `f-${l.id}`;
    if (!out.some((t) => t.key === key)) out.push({ key, name: l.name, start: { formatProfileId: l.id }, profile: l.profile });
  }
  return out;
}

/**
 * The template preselected: the one the viewer's last meeting here used (`layout` v1 → Standard,
 * else its format_profile_id), else the förening's default (its own format, or Standard).
 */
export function initialTemplate(templates: StartTemplate[], last: { layout?: string | null; format_profile_id?: string | null } | null): string {
  if (last?.layout === "v1") return STANDARD_KEY;
  const byId = last?.format_profile_id ? templates.find((t) => "formatProfileId" in t.start && t.start.formatProfileId === last.format_profile_id) : undefined;
  if (byId) return byId.key;
  return templates[1]?.key ?? STANDARD_KEY;
}

/** The start screen's `?mall=`: which format it preselects, only when it is one this förening offers. */
export function parseTemplateParam(raw: string | undefined | null): TemplateStart | null {
  if (!raw) return null;
  if (raw.startsWith("f-") && /^[0-9a-f-]{36}$/i.test(raw.slice(2))) return { formatProfileId: raw.slice(2) };
  const kind = raw.startsWith("k-") ? raw.slice(2) : null;
  return kind === "enkel" || kind === "veckomote" || kind === "styrelseprotokoll" || kind === "arsmote" ? { formatKind: kind } : null;
}
