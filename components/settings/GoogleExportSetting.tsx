"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { setGoogleExportAction } from "@/app/(app)/orgs/settings-actions";
import { Switch } from "@/components/ui/switch";
import { SaveState, useSavedValue } from "./SaveState";

/**
 * Inställningar › Möten (PR D, 0094): "Spara i Google Docs", off by default. The protocol lives in
 * Simon Says; this only copies it once, when a meeting ends, into the org's meeting folder. Google
 * appears only here: the folder and the org's Drive account (`drive`) show while it is on. Saves on
 * change (the settings' one save model). Bare rows, no box inside the panel.
 */
export function GoogleExportSetting({ orgId, on, ready, drive, extra }: { orgId: string; on: boolean; ready: boolean; drive: ReactNode; extra?: ReactNode }) {
  const t = useTranslations("org.settings.googleExport");
  const router = useRouter();
  const saved = useSavedValue(on, async (value) => {
    const r = await setGoogleExportAction(orgId, value);
    if (r.ok) router.refresh();
    return r.ok ? null : r.message;
  });
  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-start justify-between gap-6 max-[30rem]:flex-col max-[30rem]:gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <span id="google-export-title" className="font-medium">
            {t("title")}
          </span>
          <span id="google-export-text" className="max-w-[60ch] text-sm text-ink-2">
            {t("text")}
          </span>
        </div>
        <div className="flex flex-none items-center gap-3">
          <SaveState status={saved.status} />
          <Switch
            id="google-export"
            checked={saved.value}
            onCheckedChange={(v) => saved.change(v === true)}
            aria-labelledby="google-export-title"
            aria-describedby="google-export-text"
          />
        </div>
      </div>
      {saved.value && (
        <div className="flex flex-col gap-3 animate-step-in">
          {!ready && <p className="text-sm text-ink-3">{t("needsDrive")}</p>}
          {drive}
        </div>
      )}
      {extra}
    </div>
  );
}
