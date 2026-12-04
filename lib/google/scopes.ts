export const DRIVE_FILE = "https://www.googleapis.com/auth/drive.file";

/**
 * Read access to the user's whole Drive. Asked ONLY of an admin who starts "Läs in gamla
 * protokoll", by incremental consent (include_granted_scopes), never at sign-in: it lets Simon
 * Says list the meeting titles in the folders the admin picks. A Google "restricted" scope.
 */
export const DRIVE_READONLY = "https://www.googleapis.com/auth/drive.readonly";

/**
 * The only scopes we ask for at sign-in: identity, nothing in Drive (Simon, 2026-12-04). Meetings
 * live in Simon Says (PR D); Drive is asked for only where it is used, by its own consent.
 */
export const GOOGLE_SCOPES = ["openid", "email", "profile"] as const;

/**
 * The person's own Drive (drive.file), asked at the moment of use: the Google Picker in Simon Says
 * (a format, stadgar, a protocol to read) when they have no Drive grant yet. Its refresh token is
 * the one in google_tokens (a user who granted drive.file at sign-in before keeps theirs). Asked
 * WITHOUT include_granted_scopes, so this token never also carries calendar.readonly or drive.readonly.
 */
export const USER_DRIVE_SCOPES = ["openid", "email", "profile", DRIVE_FILE] as const;

/**
 * The förening's own Drive account (0070; since 2026-12-04 also the consent behind "Spara i Google
 * Docs"): identity (the address shown to admins) plus drive.file only. Never wider: no profile, no
 * drive.readonly, and asked without include_granted_scopes, so the org's long-lived token never
 * carries the connecting admin's calendar or import grants.
 */
export const DRIVE_ACCOUNT_SCOPES = ["openid", "email", DRIVE_FILE] as const;

/** The incremental request for the protocol import: the person's own Drive scopes plus drive.readonly. */
export const IMPORT_SCOPES = [...USER_DRIVE_SCOPES, DRIVE_READONLY] as const;

/**
 * Read access to the user's calendars (event titles, times, attendees). Asked ONLY of a user who
 * presses "Koppla kalender", by its own incremental consent, never at sign-in. A Google
 * "sensitive" scope (app verification before more than 100 users).
 */
export const CALENDAR_READONLY = "https://www.googleapis.com/auth/calendar.readonly";

/**
 * The calendar consent: identity plus calendar.readonly only. Deliberately WITHOUT
 * include_granted_scopes, so this long-lived token never also carries drive.readonly (the import's,
 * 24 h) or drive.file (the person's Drive token).
 */
export const CALENDAR_SCOPES = ["openid", "email", "profile", CALENDAR_READONLY] as const;

/** True when a space-separated granted-scope string includes calendar.readonly. */
export function hasCalendarReadonly(grantedScope: string | null | undefined): boolean {
  return !!grantedScope && grantedScope.split(/\s+/).includes(CALENDAR_READONLY);
}

/** True when a space-separated granted-scope string includes drive.file. */
export function hasDriveFile(grantedScope: string): boolean {
  return grantedScope.split(/\s+/).includes(DRIVE_FILE);
}

/** True when a space-separated granted-scope string includes drive.readonly. */
export function hasDriveReadonly(grantedScope: string | null | undefined): boolean {
  return !!grantedScope && grantedScope.split(/\s+/).includes(DRIVE_READONLY);
}

/**
 * The scopes Google actually granted for an access token. Supabase's session does not
 * report them (it only echoes provider_token / provider_refresh_token), so ask Google.
 * Returns null if Google doesn't answer with a scope.
 */
export async function fetchGrantedScope(
  accessToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  const res = await fetchImpl("https://oauth2.googleapis.com/tokeninfo", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ access_token: accessToken }),
  });
  if (!res.ok) return null;
  const body = (await res.json()) as { scope?: unknown };
  return typeof body.scope === "string" ? body.scope : null;
}
