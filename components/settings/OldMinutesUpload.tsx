"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Banner } from "@/components/ui/Banner";
import { Button } from "@/components/ui/button";
import { IconUpload } from "@/components/ui/icons";
import type { ImportResult } from "@/components/views/HistoryImport";
import { ProtocolUpload } from "@/components/views/ProtocolUpload";

/**
 * Inställningar: "Läs in gamla protokoll" as files (0074), for an org page without Översikt's goals
 * card (a Företag). Admins only (the route checks). Says what came in when it is done.
 */
export function OldMinutesUpload({ orgId, tree }: { orgId: string; tree: boolean }) {
  const t = useTranslations("history.upload");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);
  return (
    <div className="flex flex-col gap-4">
      {result && (
        <Banner tone={result.imported ? "success" : "warning"}>
          {[result.imported ? t("resultImported", { count: result.imported }) : t("resultNone"), result.failed ? t("someFailed", { count: result.failed }) : "", result.stopped ?? ""].filter(Boolean).join(" ")}
        </Banner>
      )}
      {open ? (
        <ProtocolUpload
          orgId={orgId}
          tree={tree}
          onDone={(r) => {
            setResult(r);
            setOpen(false);
            router.refresh();
          }}
          onCancel={() => setOpen(false)}
        />
      ) : (
        <div className="flex flex-col items-start gap-3">
          <p className="max-w-[60ch] text-sm text-ink-2">{t("settingsText")}</p>
          <Button variant="secondary" icon={<IconUpload size={18} />} onClick={() => setOpen(true)}>
            {t("open")}
          </Button>
        </div>
      )}
    </div>
  );
}
