"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Banner } from "@/components/ui/Banner";
import { Button, ButtonLink } from "@/components/ui/button";
import { IconArrowRight, IconMic } from "@/components/ui/icons";

/** Must match VOICE_NUDGE_COOKIE (lib/voice/nudge.ts, server-only). */
const COOKIE = "ss_rost_nudge";

/**
 * "Lägg in din röst så känner Simon Says igen dig": only for the signed-in person, after they have
 * been named in a few meetings. One tap to the voice section, one to hide it for a year.
 */
export function VoiceNudge() {
  const t = useTranslations("home.voiceNudge");
  const [shown, setShown] = useState(true);
  if (!shown) return null;
  return (
    <Banner
      tone="neutral"
      live={false}
      icon={<IconMic />}
      title={t("title")}
      action={
        <span className="flex flex-wrap gap-2">
          <ButtonLink href="/installningar#rost" size="sm" icon={<IconArrowRight />}>
            {t("go")}
          </ButtonLink>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              try {
                document.cookie = `${COOKIE}=0; path=/; max-age=31536000; samesite=lax`;
              } catch {
                /* blocked cookies: hidden for this visit only */
              }
              setShown(false);
            }}
          >
            {t("hide")}
          </Button>
        </span>
      }
    >
      <p>{t("text")}</p>
    </Banner>
  );
}
