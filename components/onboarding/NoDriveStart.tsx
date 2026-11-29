"use client";

import { useTranslations } from "next-intl";

/**
 * Kom igång's "Ladda upp" tile, chosen (0074): what it means, in two lines. The tile step owns the
 * mode (it saves `simon_says` when the tile is chosen) and Fortsätt moves on; old meeting notes are
 * offered in one place only, the "Era tidigare möten" step (as files in this mode).
 */
export function NoDriveStart() {
  const t = useTranslations("onboarding.noDrive");
  return (
    <div className="flex max-w-[34rem] flex-col gap-1">
      <p className="text-ink-2">{t("text")}</p>
      <p className="text-sm text-ink-3">{t("limits")}</p>
    </div>
  );
}
