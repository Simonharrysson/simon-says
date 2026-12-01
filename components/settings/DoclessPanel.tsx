"use client";

import { useTranslations } from "next-intl";
import { OldMinutesUpload } from "./OldMinutesUpload";

/**
 * Inställningar › Möten, under the chosen "Ladda upp" tile (0074): what it means, plainly, and old
 * minutes read in as files (optional).
 */
export function DoclessPanel({ orgId, tree }: { orgId: string; tree: boolean }) {
  const t = useTranslations("org.settings.docMode");
  return (
    <div className="flex max-w-[40rem] flex-col gap-4">
      <div className="flex flex-col gap-1">
        <p className="text-ink-2">{t("modes.simon_says.hint")}</p>
        <p className="text-sm text-ink-3">{t("limits")}</p>
      </div>
      <OldMinutesUpload orgId={orgId} tree={tree} />
    </div>
  );
}
