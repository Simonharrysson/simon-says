"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ButtonLink } from "@/components/ui/button";
import { IconExternal } from "@/components/ui/icons";

/** "Öppna i Google Docs": the meeting's one export (0094), done. */
export function GoogleExportLink({ url }: { url: string }) {
  const t = useTranslations("document.googleExport");
  return (
    <ButtonLink href={url} target="_blank" rel="noreferrer" variant="secondary" icon={<IconExternal />} className="max-sm:w-full">
      {t("open")}
    </ButtonLink>
  );
}

/**
 * The export failed (0094): one quiet line, "Kunde inte spara i Google Docs · Försök igen". The
 * meeting itself ended fine; this only retries the copy (POST …/google-export, the meeting id only).
 */
export function GoogleExportRetry({ meetingId }: { meetingId: string }) {
  const t = useTranslations("document.googleExport");
  const router = useRouter();
  const [state, setState] = useState<"idle" | "busy" | "again">("idle");
  const retry = async () => {
    setState("busy");
    const res = await fetch(`/api/meetings/${meetingId}/google-export`, { method: "POST" }).catch(() => null);
    const json = (await res?.json().catch(() => null)) as { status?: string } | null;
    // Done (the link shows), or no longer exported (the line goes): the page reads it again.
    if (res?.ok && (json?.status === "done" || json?.status === "none")) {
      router.refresh();
      return;
    }
    setState("again");
  };
  return (
    <p className="text-sm text-ink-3" role="status" aria-live="polite">
      {state === "again" ? t("stillFailed") : t("failed")}
      {" · "}
      <button type="button" onClick={retry} disabled={state === "busy"} className="text-ink-2 underline underline-offset-2 hover:text-ink disabled:no-underline disabled:opacity-60">
        {state === "busy" ? t("retrying") : t("retry")}
      </button>
    </p>
  );
}
