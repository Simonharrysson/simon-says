// Röster: the consent a person gives under Konto → "Din röst" (GDPR art. 9, explicit). The text is
// in lib/i18n/messages/{sv,en}/account.json (voice.consent*, voice.sentences); this version is
// stored with each voice profile. Change the text → bump the version.

// 2026-12-07: ElevenLabs transcribes the reading live, to follow the words (never stored).
export const VOICE_CONSENT_VERSION = "2026-12-07";

/** pyannote takes at most 30 s for a voiceprint; the recording stops a little before. */
export const ENROL_MAX_MS = 28_000;
/** Shorter than this is not enough voice to learn from. */
export const ENROL_MIN_MS = 8_000;
/** A 28 s Opus file is about 100 KB; this is a generous ceiling, never a meeting. */
export const ENROL_MAX_BYTES = 1_000_000;
/** Enrolment attempts per user an hour (each one is a paid voiceprint). */
export const ENROL_PER_HOUR = 5;

/**
 * Less voice than this in an enrolment (lib/voice/activity.ts, measured in the browser) is refused
 * before anything is sent: too quiet or too little to make a good voiceprint from.
 */
export const ENROL_MIN_VOICED_MS = 10_000;

/**
 * "Testa" after an enrolment: three short sentences, about 12 s read aloud. Fewer than ~9 s of
 * speech and pyannote's confidence says nothing (lib/voice/align.ts MIN_TEST_SPEECH_S): a 2026-12-06
 * test with one sentence (~4 s) scored the user's own fresh voice 16 %.
 */
export const TEST_MAX_MS = 22_000;
export const TEST_MIN_MS = 7_000;
/**
 * Less voice than this in the test clip: "too short", without a paid call. Below pyannote's own
 * bar (9 s of speech, checked by the server), so a brisk reader is never turned away here.
 */
export const TEST_MIN_VOICED_MS = 7_000;
/**
 * A 22 s Opus clip at 32 kbit/s is about 90 KB. The cost is booked by what these bytes could hold
 * at the lowest bitrate (lib/voice/self-test.ts), so the ceiling also bounds the spend.
 */
export const TEST_MAX_BYTES = 128_000;
/** Tests per user a day (each one is a paid identification, billed as at least 20 s). */
export const TEST_PER_DAY = 5;

/** Hides Kom igång's voice reminder (read by the server, so the card never jumps). */
export const VOICE_HINT_COOKIE = "ss_rost_hint";

/** Following the words as they are read (/api/voice/follow): one realtime session, at most this long. */
export const FOLLOW_MAX_SECONDS = 35;
/** Follow sessions per user an hour: five enrolments and five tests, with room for a few restarts. */
export const FOLLOW_PER_HOUR = 15;
/** And a day: a handful of tries on a bad day, never a running meter. */
export const FOLLOW_PER_DAY = 30;
