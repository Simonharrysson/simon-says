// Röster: the consent a person gives under Konto → "Din röst" (GDPR art. 9, explicit). The text is
// in lib/i18n/messages/{sv,en}/account.json (voice.consent*, voice.sentences); this version is
// stored with each voice profile. Change the text → bump the version.

export const VOICE_CONSENT_VERSION = "2026-12-01";

/** pyannote takes at most 30 s for a voiceprint; the recording stops a little before. */
export const ENROL_MAX_MS = 28_000;
/** Shorter than this is not enough voice to learn from. */
export const ENROL_MIN_MS = 8_000;
/** A 28 s Opus file is about 100 KB; this is a generous ceiling, never a meeting. */
export const ENROL_MAX_BYTES = 1_000_000;
/** Enrolment attempts per user an hour (each one is a paid voiceprint). */
export const ENROL_PER_HOUR = 5;

/** "Testa" after an enrolment: one short sentence, a few seconds; never a meeting. */
export const TEST_MAX_MS = 10_000;
export const TEST_MIN_MS = 2_500;
/**
 * A 10 s Opus clip at 32 kbit/s is about 40 KB. The cost is booked by what these bytes could hold
 * at the lowest bitrate (lib/voice/self-test.ts), so the ceiling also bounds the spend.
 */
export const TEST_MAX_BYTES = 64_000;
/** Tests per user a day (each one is a paid identification, billed as at least 20 s). */
export const TEST_PER_DAY = 5;

/** Hides Kom igång's voice reminder (read by the server, so the card never jumps). */
export const VOICE_HINT_COOKIE = "ss_rost_hint";
