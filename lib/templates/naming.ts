import type { FormatProfile } from "@/lib/formats/schema";
import { skeletonOutline } from "@/lib/formats/skeleton";

// A template's name and what tells it apart (Simon, 2026-12: "they should name the format"). Pure,
// so the settings page, the start card and the tests share it. Nothing is renamed in the DB: an
// automatic name only asks the org's admins to give one.

/**
 * A name the app gave, not the org: the backfill's and Mötesformat's "Ert format", "Ert format 2"
 * (0093 free_template_name), its English form, the "(inlärt …)" label of a learned format, and the
 * empty upload's "Mall".
 */
const AUTO_NAME = /^(?:ert format|your format)(?: \d+| \((?:inlärt|learned) [^)]*\))?$|^mall(?: \d+)?$/;
export const isAutoTemplateName = (name: string): boolean => AUTO_NAME.test(name.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase());

/** The words a summary is written in (sv or en, from messages formats.templates.summary). */
export interface SummaryWords {
  agenda: string;
  numbered: string;
  paragraph: string;
  fields: string;
  tasks: string;
  signatures: string;
}

/** The words from a translator scoped to formats.templates.summary (server or client). */
export const summaryWordsOf = (t: (key: keyof SummaryWords) => string): SummaryWords => ({
  agenda: t("agenda"),
  numbered: t("numbered"),
  paragraph: t("paragraph"),
  fields: t("fields"),
  tasks: t("tasks"),
  signatures: t("signatures"),
});

const MAX_ITEMS = 4;

/** "Agenda: Godkänn dagordning, Från förra veckan, Övrigt · numrerad": the items a meeting in it starts with and how they are numbered. */
export function templateSummary(profile: FormatProfile, w: SummaryWords): string {
  const labels = skeletonOutline(profile).map((i) => i.label);
  const agenda = labels.length ? `${w.agenda}: ${labels.slice(0, MAX_ITEMS).join(", ")}${labels.length > MAX_ITEMS ? " …" : ""}` : null;
  const numbering = profile.numbering === "numbered" ? w.numbered : profile.numbering === "paragraph" ? w.paragraph : null;
  return [agenda, numbering].filter(Boolean).join(" · ");
}

/** What else sets a format apart, in the order it is added when two summaries read the same. */
function extras(profile: FormatProfile, w: SummaryWords): string[] {
  return [
    profile.title,
    profile.infoTable?.length ? `${w.fields}: ${profile.infoTable.join(", ")}` : "",
    profile.tasksSection ? `${w.tasks}: ${profile.tasksSection.label}` : "",
    profile.signatures?.length ? `${w.signatures}: ${profile.signatures.join(", ")}` : "",
  ];
}

/**
 * Each template's summary, in order. Where two read the same, each gets what differs among them
 * (title, info fields, tasks section, signatures), so two templates never look alike when their
 * formats differ. Formats that are the same read the same.
 */
export function templateSummaries(profiles: FormatProfile[], w: SummaryWords): string[] {
  const base = profiles.map((p) => templateSummary(p, w));
  return profiles.map((p, i) => {
    const same = profiles.filter((_, j) => base[j] === base[i]);
    if (same.length < 2) return base[i];
    const all = same.map((q) => extras(q, w));
    const mine = extras(p, w);
    const differing = mine.filter((part, k) => part && all.some((e) => e[k] !== part));
    return [base[i], ...differing].filter(Boolean).join(" · ");
  });
}
