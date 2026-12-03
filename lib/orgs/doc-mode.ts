// Where a förening's meeting documents lived (0074): `drive` (a Google Doc per meeting) or
// `simon_says` ("Ladda upp"). Since PR D every org's protocol lives in Simon Says (startsDocless);
// the mode is kept for old rows and the onboarding's history step only. Pure.

export const DOC_MODES = ["drive", "simon_says"] as const;
export type DocMode = (typeof DOC_MODES)[number];

export const isDocMode = (v: unknown): v is DocMode => typeof v === "string" && (DOC_MODES as readonly string[]).includes(v);

/** An org row's mode; a row read before 0074 (no column) is `drive`. */
export const docModeOf = (org: { doc_mode?: string | null } | null | undefined): DocMode => (org?.doc_mode === "simon_says" ? "simon_says" : "drive");

/**
 * Meetings of this org start without a Google Doc. Every förening and Företag since PR D (spec
 * 2026-12-02 "The protocol lives in Simon Says", decision 2): the protocol is the Simon Says
 * document, whatever `doc_mode` says (the column stays, unused by the start); Google is only an
 * optional export at the end (`orgs.google_export`, 0094). Privat has its own rule (start.ts).
 */
export const startsDocless = (org: { doc_mode?: string | null; kind?: string | null } | null | undefined): boolean =>
  Boolean(org) && org?.kind !== "privat";

/**
 * The start options a docless org meeting keeps: everything about WHO the meeting is for (group,
 * Privat möte, attendees, calendar event, test, capture) and which template it follows (a format
 * profile or a standard kind, goals ticked as items: the in-app document is built from it);
 * everything that needs a Doc (an agenda Doc, a transcript tab, a Privat Doc) is dropped
 * server-side, so a stale page can never ask for it.
 */
export function doclessStartOptions<T extends object>(opts: T): Omit<T, "agendaDocId" | "agendaCreatedByApp" | "transcriptInDoc" | "withDoc" | "docMode"> {
  const { agendaDocId: _a, agendaCreatedByApp: _b, transcriptInDoc: _e, withDoc: _f, docMode: _g, ...rest } = opts as Record<string, unknown>;
  return rest as Omit<T, "agendaDocId" | "agendaCreatedByApp" | "transcriptInDoc" | "withDoc" | "docMode">;
}
