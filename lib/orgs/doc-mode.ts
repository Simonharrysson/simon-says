// Where a förening's meeting documents live (0074): `drive` (a Google Doc per meeting, today) or
// `simon_says` ("Ladda upp": no Google Doc, the notes live in Simon Says and download as Word or
// PDF). Pure; shared by the start, the settings and the pages.

export const DOC_MODES = ["drive", "simon_says"] as const;
export type DocMode = (typeof DOC_MODES)[number];

export const isDocMode = (v: unknown): v is DocMode => typeof v === "string" && (DOC_MODES as readonly string[]).includes(v);

/** An org row's mode; a row read before 0074 (no column) is `drive`. */
export const docModeOf = (org: { doc_mode?: string | null } | null | undefined): DocMode => (org?.doc_mode === "simon_says" ? "simon_says" : "drive");

/** Meetings of this org start without a Google Doc. */
export const startsDocless = (org: { doc_mode?: string | null; kind?: string | null } | null | undefined): boolean =>
  docModeOf(org) === "simon_says" && org?.kind !== "privat";

/**
 * The start options a docless org meeting keeps: everything about WHO the meeting is for (group,
 * Privat möte, attendees, calendar event, test, capture) stays; everything that needs a Doc (an
 * agenda Doc, a learned format, goal items in the Doc, a transcript tab) is dropped server-side,
 * so a stale page can never ask for it. The format is always Enkel.
 */
export function doclessStartOptions<T extends object>(opts: T): Omit<T, "agendaDocId" | "agendaCreatedByApp" | "formatProfileId" | "goalIds" | "transcriptInDoc" | "withDoc"> & { formatKind: "enkel" } {
  const { agendaDocId: _a, agendaCreatedByApp: _b, formatProfileId: _c, goalIds: _d, transcriptInDoc: _e, withDoc: _f, ...rest } = opts as Record<string, unknown>;
  return { ...(rest as Omit<T, "agendaDocId" | "agendaCreatedByApp" | "formatProfileId" | "goalIds" | "transcriptInDoc" | "withDoc">), formatKind: "enkel" };
}
