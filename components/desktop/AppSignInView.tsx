"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { SignOutForm } from "@/components/auth/SignOutForm";
import { Banner } from "@/components/ui/Banner";
import type { FormAction } from "@/components/ui/ConfirmAction";
import { Button } from "@/components/ui/button";

type State = { state: "idle" } | { state: "working" } | { state: "done"; link: string } | { state: "error" };

/** The confirm card of /appen/logga-in: one press mints the code and hands it to the app. */
export function AppSignInView({ challenge, email, next, switchAccount }: { challenge: string | null; email: string; next: string; switchAccount: FormAction }) {
  const t = useTranslations("login");
  const [s, setS] = useState<State>({ state: "idle" });

  const confirm = async () => {
    setS({ state: "working" });
    try {
      const res = await fetch("/api/desktop/auth/code", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ challenge }),
      });
      const body = (await res.json().catch(() => null)) as { link?: string } | null;
      if (!res.ok || typeof body?.link !== "string" || !body.link.startsWith("simonsays://auth?")) throw new Error("mint");
      setS({ state: "done", link: body.link });
      window.location.href = body.link;
    } catch {
      setS({ state: "error" });
    }
  };

  return (
    <div className="mx-auto w-full px-gutter max-w-[40rem] grid items-start justify-items-center pt-[clamp(1rem,6vh,4rem)]">
      <div data-card className="w-full max-w-[30rem] rounded-lg bg-surface p-[clamp(1.5rem,4vw,2.5rem)] shadow-panel flex flex-col gap-6">
        {challenge === null ? (
          <p className="text-ink-2">{t("appBadLink")}</p>
        ) : (
          <>
            <div className="flex flex-col gap-2">
              <h1 className="text-2xl wrap-anywhere">{t("appTitle", { email })}</h1>
              <p className="text-ink-2">{s.state === "done" ? t("appDone") : t("appIntro")}</p>
              {s.state !== "done" && <p className="text-sm text-ink-3">{t("appOnlyIfYou")}</p>}
            </div>
            {s.state === "error" && <Banner tone="danger" title={t("appFailed")} />}
            {s.state === "done" ? (
              <Button variant="secondary" size="lg" onClick={() => (window.location.href = s.link)}>
                {t("appOpenAgain")}
              </Button>
            ) : (
              <Button variant="primary" size="lg" loading={s.state === "working"} onClick={confirm}>
                {s.state === "working" ? t("appWorking") : t("appConfirm")}
              </Button>
            )}
            <SignOutForm action={switchAccount} className="flex items-center text-sm text-ink-2">
              <input type="hidden" name="next" value={next} />
              <Button type="submit" variant="ghost" size="sm">
                {t("appSwitch")}
              </Button>
            </SignOutForm>
          </>
        )}
      </div>
    </div>
  );
}
