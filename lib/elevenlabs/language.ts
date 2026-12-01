// The transcription language of a meeting (Mötesspråk, 0084). Pure: server, client and tests.
//
// Auto-detect heard Swedish as Norwegian in a real meeting (2026-12-01), so a meeting now names
// its language: the förening's setting (Inställningar → Möten), else the language of the person
// starting it. Privat always follows its owner's language. "auto" keeps multilang_mode (mixed
// Swedish and English, mid-sentence switches) as before.

export const MEETING_LANGUAGES = ["sv", "en", "auto"] as const;
export type MeetingLanguage = (typeof MEETING_LANGUAGES)[number];

export function isMeetingLanguage(v: unknown): v is MeetingLanguage {
  return typeof v === "string" && (MEETING_LANGUAGES as readonly string[]).includes(v);
}

/**
 * The language a meeting is transcribed in. `orgSetting`: orgs.meeting_language (null: never set);
 * `userLocale`: the starter's saved UI language (null: unknown → Swedish).
 */
export function sttLanguage(org: { kind?: string | null; meeting_language?: unknown } | null, userLocale: string | null): MeetingLanguage {
  const fromUser: MeetingLanguage = userLocale === "en" ? "en" : "sv";
  if (!org || org.kind === "privat") return fromUser;
  return isMeetingLanguage(org.meeting_language) ? org.meeting_language : fromUser;
}
