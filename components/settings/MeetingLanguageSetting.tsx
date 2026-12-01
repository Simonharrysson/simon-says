"use client";

import { useId } from "react";
import { useTranslations } from "next-intl";
import { hintClass } from "@/components/ui/Field";
import { NativeSelect } from "@/components/ui/native-select";
import { setMeetingLanguageAction } from "@/app/(app)/orgs/settings-actions";
import { MEETING_LANGUAGES, type MeetingLanguage } from "@/lib/elevenlabs/language";
import { SaveState, useSavedValue } from "./SaveState";

type Choice = MeetingLanguage | "starter";
const CHOICES: Choice[] = ["starter", ...MEETING_LANGUAGES];

/**
 * Inställningar → Möten → Under mötet: "Mötesspråk" (0084). The language the speech is written
 * down in; Automatiskt follows switches mid-sentence; Startarens språk (nothing saved): the
 * language of whoever starts the meeting. Saves on change.
 */
export function MeetingLanguageSetting({ orgId, value }: { orgId: string; value: MeetingLanguage | null }) {
  const t = useTranslations("org.settings.language");
  const id = useId();
  const lang = useSavedValue<Choice>(value ?? "starter", async (v) => {
    const r = await setMeetingLanguageAction(orgId, v);
    return r.ok ? null : r.message;
  });
  return (
    <div className="flex items-start justify-between gap-4 max-[30rem]:flex-col max-[30rem]:gap-1">
      <div className="flex min-w-0 flex-col gap-1">
        <label htmlFor={id} className="font-medium">
          {t("label")}
        </label>
        <span className={hintClass}>{t("hint")}</span>
        <NativeSelect
          id={id}
          className="mt-2 max-w-[16rem]"
          value={lang.value}
          onChange={(e) => lang.change(e.target.value as Choice)}
        >
          {CHOICES.map((l) => (
            <option key={l} value={l}>
              {t(`options.${l}`)}
            </option>
          ))}
        </NativeSelect>
      </div>
      <SaveState status={lang.status} className="flex-none" />
    </div>
  );
}
