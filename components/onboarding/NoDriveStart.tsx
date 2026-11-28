"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { IconArrowRight, IconUpload } from "@/components/ui/icons";
import { ProtocolUpload } from "@/components/views/ProtocolUpload";
import type { ImportResult } from "@/components/views/HistoryImport";

/**
 * Kom igång's "Ladda upp" tile, chosen (0072): what it means in two lines, then two equal ways
 * on: "Börja från noll" or "Ladda upp gamla protokoll" (optional; PDF, Word, text, so goals and
 * the history work from the first meeting). The tile step owns the mode: it saves `simon_says`
 * with `setDocModeAction` when the tile is chosen, and renders this under it.
 */
export function NoDriveStart({ orgId, onContinue }: { orgId: string; onContinue: (r: ImportResult | null) => void }) {
  const t = useTranslations("onboarding.noDrive");
  const [uploading, setUploading] = useState(false);
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <p className="text-ink-2">{t("text")}</p>
        <p className="text-sm text-ink-3">{t("limits")}</p>
      </div>
      {uploading ? (
        <ProtocolUpload orgId={orgId} onDone={(r) => onContinue(r)} onCancel={() => setUploading(false)} cancelLabel={t("back")} />
      ) : (
        <div className="grid grid-cols-2 gap-3 max-[30rem]:grid-cols-1">
          <Button variant="secondary" size="lg" icon={<IconArrowRight size={18} />} onClick={() => onContinue(null)}>
            {t("fresh")}
          </Button>
          <Button variant="secondary" size="lg" icon={<IconUpload size={18} />} onClick={() => setUploading(true)}>
            {t("upload")}
          </Button>
        </div>
      )}
    </div>
  );
}
