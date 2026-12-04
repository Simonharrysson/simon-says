"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Banner } from "@/components/ui/Banner";
import { Button } from "@/components/ui/button";
import { IconX } from "@/components/ui/icons";
import { Panel } from "@/components/ui/Panel";
import type { JobView } from "@/lib/history/progress";
import { HistoryImport, type ImportAccess, type ImportPhase, type ImportResult } from "./HistoryImport";
import { ProtocolUpload } from "./ProtocolUpload";

// "Läs in gamla protokoll" on Möten (admins). It was the Översikt tab's last part once goals were
// removed: a quiet button under the meetings that opens the import (from Drive, or as files), and
// the line about what was read in, with "Ta bort dem". Opens by itself while an import runs or
// when Google's consent comes back (`?import=1`).

export type OldMinutesPhase =
  | { phase: "idle" }
  /** A message after an import or a failed action. */
  | { phase: "message"; message: string; tone?: "warning" | "success" }
  /** From Drive (todo #7). `consent`: back from Google's drive.readonly consent. */
  | { phase: "import"; initial?: ImportPhase; consent?: "ok" | "nej" | "fel" | "konto"; demoNow?: number }
  /** As files (PDF, Word, text; 0074): no Google account needed. */
  | { phase: "upload" };

export interface OldMinutesImportProps {
  orgId: string;
  /** Imported old protocols (0032). */
  historyCount?: number;
  /** The drive.readonly grant and the org's meeting folder. */
  importAccess?: ImportAccess;
  /** An import that is running, or finished and not yet closed (0036): opens the panel. */
  importJob?: JobView | null;
  /** "Ladda upp" (0074): no Google Docs, so old minutes come in as files only. */
  docless?: boolean;
  /** The org uses the tree: an import starts on "Bara jag" (0082). */
  tree?: boolean;
  /** Where to start (back from Google's consent, /design). */
  initial?: OldMinutesPhase;
}

export function OldMinutesImport({ orgId, historyCount = 0, importAccess = { driveReadonly: false, email: null, meetingFolder: null }, importJob, docless = false, tree = false, initial }: OldMinutesImportProps) {
  const t = useTranslations("overview");
  const common = useTranslations("common");
  const router = useRouter();
  const [view, setView] = useState<OldMinutesPhase>(initial ?? (importJob ? { phase: "import", initial: { phase: "job", job: importJob } } : { phase: "idle" }));
  const [clearing, setClearing] = useState<"idle" | "confirm" | "busy">("idle");

  const close = () => {
    router.refresh();
    setView({ phase: "idle" });
  };
  const imported = (r: ImportResult) => {
    router.refresh();
    const parts = [r.imported ? t("importedCount", { count: r.imported }) : "", r.failed ? t("failedCount", { count: r.failed }) : "", r.stopped ?? ""].filter(Boolean);
    setView({ phase: "message", message: parts.join(" ") || t("noneImported"), ...(r.imported ? { tone: "success" as const } : {}) });
  };
  const clearHistory = async () => {
    setClearing("busy");
    try {
      const res = await fetch(`/api/orgs/${orgId}/history`, { method: "DELETE" });
      if (!res.ok) {
        const json = (await res.json().catch(() => null)) as { message?: string } | null;
        setView({ phase: "message", message: json?.message ?? t("clearFailed") });
      }
      router.refresh();
    } catch {
      setView({ phase: "message", message: t("offline") });
    } finally {
      setClearing("idle");
    }
  };

  const open = view.phase === "import" || view.phase === "upload";
  if (open) {
    return (
      <Panel title={t("importOld")} titleId="old-minutes-title" className="motion-safe:animate-[tab-in_180ms_var(--ease-out)_backwards]">
        {view.phase === "upload" ? (
          <ProtocolUpload orgId={orgId} tree={tree} onDone={imported} onCancel={close} />
        ) : (
          <HistoryImport
            orgId={orgId}
            tree={tree}
            access={importAccess}
            consent={view.consent}
            initial={view.initial}
            demoNow={view.demoNow}
            onDone={imported}
            onProposal={(_proposal, notice) => {
              router.refresh();
              setView({ phase: "message", message: notice || t("noneImported"), tone: "success" });
            }}
            onCancel={close}
          />
        )}
      </Panel>
    );
  }

  // Closed: one quiet row under the meetings (no card), the message above it when there is one.
  return (
    <div className="flex flex-col gap-3" data-old-minutes>
      {view.phase === "message" && (
        <Banner
          tone={view.tone ?? "danger"}
          action={
            <Button variant="ghost" size="sm" iconOnly icon={<IconX size={16} />} onClick={() => setView({ phase: "idle" })}>{t("closeMessage")}</Button>
          }
        >
          {view.message}
        </Banner>
      )}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-ink-3">
        {/* Old minutes: from Drive, or as files (the only way without Drive, 0074). */}
        <Button variant="ghost" size="sm" onClick={() => setView({ phase: docless ? "upload" : "import" })}>
          {t("importOld")}
        </Button>
        {!docless && (
          <Button variant="ghost" size="sm" onClick={() => setView({ phase: "upload" })}>
            {t("uploadFiles")}
          </Button>
        )}
        {historyCount > 0 && (
          <>
            <span aria-hidden="true">·</span>
            <span>{t("historyBasis", { count: historyCount })}</span>
            {clearing === "idle" ? (
              <Button variant="ghost" size="sm" onClick={() => setClearing("confirm")}>
                {t("removeThem")}
              </Button>
            ) : (
              <>
                <span>{t("removeAllConfirm")}</span>
                <Button variant="danger-ghost" size="sm" loading={clearing === "busy"} onClick={clearHistory}>
                  {t("remove")}
                </Button>
                <Button variant="ghost" size="sm" disabled={clearing === "busy"} onClick={() => setClearing("idle")}>
                  {common("cancel")}
                </Button>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
