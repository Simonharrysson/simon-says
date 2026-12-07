import { toLocale } from "@/lib/i18n/config";
import { messages } from "@/lib/i18n/messages";
import { VOICE_CONSENT_VERSION } from "./consent";
import type { ServerConsent } from "./refusal";

/**
 * The consent as the server holds it now (lib/voice/refusal.ts): the version an enrolment must
 * carry, and the exact text it stands for, in the person's language (the `lang` cookie). Sent with
 * a "consent" refusal, so a page built before the text changed can show the new one.
 */
export function currentConsent(lang: string | undefined | null): ServerConsent {
  const voice = messages[toLocale(lang)].account.voice;
  return { version: VOICE_CONSENT_VERSION, title: voice.consentTitle, text: voice.consentText };
}
