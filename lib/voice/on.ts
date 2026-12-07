import "server-only";
import { getEnv } from "@/lib/env";

// Röster's switches, in a module of their own: pages read them without pulling in the speaker model
// (lib/voice/embed.ts is traced only into the routes that run it).

/** Enrolment, "Testa", Konto's voice section and its reminders: on unless the kill switch is (no vendor, no cost). */
export function voiceEnrolOn(): boolean {
  return !getEnv().KILL_SWITCH;
}

/** Matching in meetings: VOICE_ID_ENABLED, and no kill switch. */
export function voiceIdOn(): boolean {
  const env = getEnv();
  return env.VOICE_ID_ENABLED && !env.KILL_SWITCH;
}
