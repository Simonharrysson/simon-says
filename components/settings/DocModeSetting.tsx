"use client";

import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { hintClass } from "@/components/ui/Field";
import { tileClass, tileOnClass } from "@/components/ui/tile";
import { SaveState, useSavedValue } from "@/components/settings/SaveState";
import { setDocModeAction, type SettingResult } from "@/app/(app)/orgs/settings-actions";
import { DOC_MODES, type DocMode } from "@/lib/orgs/doc-mode";
import { cn } from "@/lib/utils";

/**
 * Inställningar › Möten: "Var ska mötesdokumenten ligga?" (0072, admins). Google Drive (a Doc per
 * meeting, the meeting folder below) or in Simon Says ("Ladda upp": no Google account needed, the
 * meeting page downloads as Word or PDF). Saves on change, the settings' one save model. In
 * Simon Says mode the folder is not shown (nothing is written to Drive); it is kept, so switching
 * back finds it again. Says plainly what the Drive-free mode does not do yet.
 */
export function DocModeSetting({
  orgId,
  mode: saved,
  children,
  save: saveMode = setDocModeAction,
}: {
  orgId: string;
  mode: DocMode;
  /** The Drive folder setting, shown in Drive mode only. */
  children?: ReactNode;
  save?: (orgId: string, mode: DocMode) => Promise<SettingResult>;
}) {
  const t = useTranslations("org.settings.docMode");
  const setting = useSavedValue(saved, async (v) => {
    const r = await saveMode(orgId, v);
    return r.ok ? null : r.message;
  });
  const mode = setting.value;
  return (
    <div className="flex flex-col gap-6">
      <fieldset className="flex max-w-[40rem] flex-col gap-3">
        <div className="mb-1 flex items-baseline justify-between gap-4">
          <legend className="font-medium">{t("legend")}</legend>
          <SaveState status={setting.status} className="flex-none" />
        </div>
        {DOC_MODES.map((m) => {
          const checked = mode === m;
          return (
            <label key={m} className={cn("flex min-h-11 cursor-pointer items-start gap-3 rounded-lg p-4 transition-colors duration-120", checked ? tileOnClass : tileClass)}>
              <input type="radio" name="doc_mode" value={m} checked={checked} onChange={() => setting.change(m)} className="mt-1 size-4 accent-[var(--ink)]" />
              <span className="flex flex-col gap-1">
                <span className="font-medium">{t(`modes.${m}.title`)}</span>
                <span className={hintClass}>{t(`modes.${m}.hint`)}</span>
              </span>
            </label>
          );
        })}
        {mode === "simon_says" && <p className="text-sm text-ink-3">{t("limits")}</p>}
      </fieldset>
      {mode === "drive" && children}
    </div>
  );
}
