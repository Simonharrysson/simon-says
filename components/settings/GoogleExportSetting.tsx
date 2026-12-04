"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { connectDriveAccount } from "@/app/(app)/orgs/drive-account-actions";
import { setGoogleExportAction } from "@/app/(app)/orgs/settings-actions";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { SaveState, useSavedValue } from "./SaveState";

/**
 * Inställningar › Möten (PR D, 0094): "Spara i Google Docs", off by default. The protocol lives in
 * Simon Says; this only copies it once, when a meeting ends, into the org's meeting folder. Google
 * appears only here: the folder and the org's Drive account (`drive`) show while it is on. Saves on
 * change (the settings' one save model). Bare rows, no box inside the panel.
 *
 * Sign-in asks for no Drive (2026-12-04), so Drive is asked for HERE: turning it on without a usable
 * Drive account of the org (`accountUsable`) first says which account to pick (a shared one, not
 * the admin's own), then goes to Google's consent for the org's Drive account (drive.file only, no
 * login_hint) instead of saving. The callback turns it on
 * only once that succeeded; a cancel comes back with `driveResult` nej/fel and the setting still off,
 * said in one quiet line. `connectable` false (an org the Drive account can't be connected for):
 * the plain save, as before.
 */
export function GoogleExportSetting({
  orgId,
  on,
  ready,
  drive,
  extra,
  accountUsable = true,
  connectable = false,
  driveResult = null,
  unavailable = false,
}: {
  orgId: string;
  on: boolean;
  ready: boolean;
  drive: ReactNode;
  extra?: ReactNode;
  accountUsable?: boolean;
  connectable?: boolean;
  driveResult?: "ok" | "nej" | "fel" | "bort" | null;
  /** The org can never export (groups on: lib/export/google.ts exportable()): one quiet line, no switch. */
  unavailable?: boolean;
}) {
  const t = useTranslations("org.settings.googleExport");
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const [toGoogle, setToGoogle] = useState(false);
  // Turned on without a Drive account: first one line on which account to pick, then Google.
  const [choosing, setChoosing] = useState(false);
  const saved = useSavedValue(on, async (value) => {
    const r = await setGoogleExportAction(orgId, value);
    if (r.ok) router.refresh();
    return r.ok ? null : r.message;
  });
  // Back to this page from Google with the browser's back button (bfcache): off again.
  useEffect(() => {
    const reset = (e: PageTransitionEvent) => {
      if (!e.persisted) return;
      setToGoogle(false);
      setChoosing(false);
    };
    window.addEventListener("pageshow", reset);
    return () => window.removeEventListener("pageshow", reset);
  }, []);
  const needsConsent = connectable && !accountUsable;
  const change = (value: boolean) => {
    if (value && !saved.value && needsConsent) {
      // Saved only after Google said yes (the Drive account callback).
      setChoosing(true);
      return;
    }
    if (!value && choosing) {
      setChoosing(false);
      return;
    }
    saved.change(value);
  };
  const toGoogleNow = () => {
    setToGoogle(true);
    form.current?.requestSubmit();
  };
  const checked = saved.value || toGoogle || choosing;
  if (unavailable) {
    return (
      <div className="flex flex-col gap-6">
        <div className="flex min-w-0 flex-col gap-1">
          <span className="font-medium">{t("title")}</span>
          <span className="max-w-[60ch] text-sm text-ink-3">{t("unavailable")}</span>
        </div>
        {extra}
      </div>
    );
  }
  // Back from a consent that didn't give access: still off, one quiet line.
  const notOn = !checked && (driveResult === "nej" || driveResult === "fel") ? driveResult : null;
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
          {!checked && needsConsent && <span className="max-w-[60ch] text-sm text-ink-3">{t("asks")}</span>}
        </div>
        <div className="flex flex-none items-center gap-3">
          {toGoogle ? (
            <span className="text-sm text-ink-3" role="status">
              {t("toGoogle")}
            </span>
          ) : (
            <SaveState status={saved.status} />
          )}
          <Switch
            id="google-export"
            checked={checked}
            disabled={toGoogle}
            onCheckedChange={(v) => change(v === true)}
            aria-labelledby="google-export-title"
            aria-describedby="google-export-text"
          />
        </div>
      </div>
      {connectable && (
        <form ref={form} action={connectDriveAccount} hidden>
          <input type="hidden" name="orgId" value={orgId} />
          <input type="hidden" name="from" value="installningar" />
          <input type="hidden" name="intent" value="export" />
        </form>
      )}
      {choosing && (
        <div className="flex flex-col items-start gap-3 animate-step-in">
          <p className="max-w-[60ch] text-sm text-ink-2">{t("chooseAccount")}</p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" onClick={toGoogleNow} loading={toGoogle}>
              {t("chooseAccountGo")}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setChoosing(false)} disabled={toGoogle}>
              {t("chooseAccountCancel")}
            </Button>
          </div>
        </div>
      )}
      {notOn && (
        <p className="text-sm text-ink-3" role="status">
          {t(notOn === "nej" ? "cancelled" : "failed")}
        </p>
      )}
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
