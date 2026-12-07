// Röster: the consent a person gives under Konto → "Din röst" (GDPR art. 9, explicit). The text is
// in lib/i18n/messages/{sv,en}/account.json (voice.consent*, voice.sentences); this version is
// stored with each voice profile. Change the text → bump the version.

// 2026-12-07: ElevenLabs transcribes the reading live, to follow the words (never stored).
// 2026-12-07.4: the voiceprint is made and compared by our own code at Vercel in Stockholm (no
// pyannoteAI); no other service compares voices, and the voiceprint never leaves us.
export const VOICE_CONSENT_VERSION = "2026-12-07.4";

/** The reading stops by itself after this long. */
export const ENROL_MAX_MS = 28_000;
/** Shorter than this is not enough voice to learn from. */
export const ENROL_MIN_MS = 8_000;
/**
 * The browser sends the reading as 16 kHz mono 16-bit WAV (lib/voice/wav.ts): 32 kB a second, so
 * 28 s is about 900 kB. This allows a little over 31 s, never a meeting.
 */
export const ENROL_MAX_BYTES = 1_000_000;
/** Enrolment attempts per user an hour (each one runs the model a dozen times). */
export const ENROL_PER_HOUR = 5;
/** The server's own check: less speech than this (lib/voice/score.ts speechSeconds) is "too short". */
export const ENROL_MIN_SPEECH_S = 6;

/**
 * Less voice than this in an enrolment (lib/voice/activity.ts, measured in the browser) is refused
 * before anything is sent: too quiet or too little to make a good voiceprint from.
 */
export const ENROL_MIN_VOICED_MS = 10_000;

/**
 * "Testa" after an enrolment: three short sentences, about 12 s read aloud, checked against one's
 * own voiceprint (lib/voice/self-test.ts). The model is sure on 3–6 s of speech already (94 % of
 * such real lines recognised, 2026-12-07); under MIN_TEST_SPEECH_S the answer is "short".
 */
export const TEST_MAX_MS = 22_000;
export const TEST_MIN_MS = 3_500;
/**
 * Less voice than this in the test clip (measured in the browser): "too short", nothing sent. Below
 * the server's own bar (MIN_TEST_SPEECH_S), so a brisk reader is never turned away here.
 */
export const TEST_MIN_VOICED_MS = 3_500;
/** Less speech than this, measured by the server: "too short", never a score. */
export const MIN_TEST_SPEECH_S = 4;
/** A 22 s clip as 16 kHz mono WAV is about 700 kB; this allows a little over 24 s. */
export const TEST_MAX_BYTES = 780_000;
/** Tests per user a day. */
export const TEST_PER_DAY = 5;

/** Hides Kom igång's voice reminder (read by the server, so the card never jumps). */
export const VOICE_HINT_COOKIE = "ss_rost_hint";

/** Following the words as they are read (/api/voice/follow): one realtime session, at most this long. */
export const FOLLOW_MAX_SECONDS = 35;
/** Follow sessions per user an hour: five enrolments and five tests, with room for a few restarts. */
export const FOLLOW_PER_HOUR = 15;
/** And a day: a handful of tries on a bad day, never a running meter. */
export const FOLLOW_PER_DAY = 30;
