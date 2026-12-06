"use client";

import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { Banner } from "@/components/ui/Banner";
import { ConfirmAction, type FormAction } from "@/components/ui/ConfirmAction";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { ButtonLink } from "@/components/ui/button";
import { browserHandoffHref, useInDesktopApp } from "@/lib/desktop/app-bridge";

import type { CalendarResult } from "@/lib/calendar/events";

/** The result line after "Koppla kalender" / "Koppla från". */
export function CalendarResultBanner({ result }: { result?: CalendarResult }) {
  const t = useTranslations("calendar");
  if (!result) return null;
  const tone = result === "ok" || result === "fran" ? "success" : result === "fel" ? "danger" : "warning";
  return <Banner tone={tone}>{t(`result.${result}`)}</Banner>;
}

/**
 * "Koppla kalender": one button, the consent at Google; `back` is where it returns. `label`/`icon`:
 * Kom igång's own wording. In the Mac app, Google's consent can't run inside the window: the same
 * page opens in the default browser instead (where the person is signed in), with a short line.
 */
export function ConnectCalendarButton({
  action,
  back,
  variant = "secondary",
  label,
  icon,
}: {
  action: FormAction;
  back: string;
  variant?: "primary" | "secondary" | "ghost";
  label?: string;
  icon?: ReactNode;
}) {
  const t = useTranslations("calendar");
  if (useInDesktopApp()) {
    return (
      <div className="flex flex-col items-start gap-1">
        <ButtonLink href={browserHandoffHref(back)} variant={variant} icon={icon}>
          {label ?? t("connect")}
        </ButtonLink>
        <p className="text-sm text-ink-3">{t("inBrowser")}</p>
      </div>
    );
  }
  return (
    <form action={action}>
      <input type="hidden" name="back" value={back} />
      <SubmitButton variant={variant} icon={icon}>
        {label ?? t("connect")}
      </SubmitButton>
    </form>
  );
}

/**
 * Inställningar → "Kalender" (todo #14): connect the user's Google Calendar (read only), or
 * "Koppla från" (deletes our copy; confirmed, like every delete).
 */
export function CalendarConnect({
  connected,
  connect,
  disconnect,
  back,
  result,
}: {
  connected: boolean;
  connect: FormAction;
  disconnect: FormAction;
  back: string;
  result?: CalendarResult;
}) {
  const t = useTranslations("calendar");
  return (
    <div className="flex flex-col gap-4">
      <p className="text-ink-2 max-w-[68ch]">{t("connectIntro")}</p>
      <CalendarResultBanner result={result} />
      {connected ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p>{t("connected")}</p>
          <ConfirmAction
            action={disconnect}
            hidden={{ back }}
            trigger={t("disconnect")}
            triggerVariant="secondary"
            title={t("disconnectTitle")}
            description={t("disconnectText")}
            confirmLabel={t("disconnect")}
            pendingLabel={t("disconnecting")}
          />
        </div>
      ) : (
        <div>
          <ConnectCalendarButton action={connect} back={back} />
        </div>
      )}
    </div>
  );
}
