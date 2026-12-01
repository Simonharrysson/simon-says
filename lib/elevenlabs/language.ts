// The transcription language of a meeting (Mötesspråk, 0084). Pure: server, client and tests.
//
// Default: "auto" (multilang_mode), so a meeting can switch between Swedish and English at any
// time. Locking a language ruins a meeting that switches, so it is only ever an explicit choice
// an admin makes for the förening (Inställningar → Möten). Drift to a wrong language is handled
// after the fact, never by locking.

export const MEETING_LANGUAGES = ["sv", "en", "auto"] as const;
export type MeetingLanguage = (typeof MEETING_LANGUAGES)[number];

export function isMeetingLanguage(v: unknown): v is MeetingLanguage {
  return typeof v === "string" && (MEETING_LANGUAGES as readonly string[]).includes(v);
}

/**
 * The language a meeting is transcribed in: the förening's explicit choice, else "auto".
 * Privat is always "auto". `userLocale` is kept for callers; it no longer locks anything.
 */
export function sttLanguage(org: { kind?: string | null; meeting_language?: unknown } | null, userLocale: string | null): MeetingLanguage {
  void userLocale;
  if (!org || org.kind === "privat") return "auto";
  return isMeetingLanguage(org.meeting_language) ? org.meeting_language : "auto";
}
