// Remembered disclosures (components/ui/RememberedDisclosure.tsx): the cookies the server reads,
// so a closed-by-default section renders open or closed from the first paint (no layout shift).

/** Inställningar › Fler funktioner. */
export const MORE_FEATURES_COOKIE = "ss_fler_funktioner";
/** Taltid on a meeting's page. */
export const TALK_TIME_COOKIE = "ss_taltid";

/** The cookie value as a remembered open state (`"1"` open, anything else closed). */
export const isOpenCookie = (value: string | undefined) => value === "1";
