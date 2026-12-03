"use client";

import { useTranslations } from "next-intl";
import { useSearchParams } from "next/navigation";
import { Banner } from "@/components/ui/Banner";

/**
 * Back from the moment-of-use Drive consent (`/auth/callback?atkomst=drivefil`) without access:
 * one quiet line, so the person knows why the Picker didn't open. `konto`: they picked another
 * Google account than the one they are signed in with (nothing stored). `ok`: nothing to say.
 */
export function DriveConsentNotice() {
  const t = useTranslations("common.picker.consent");
  const result = useSearchParams().get("drivefil");
  if (result !== "nej" && result !== "konto" && result !== "fel") return null;
  return (
    <div className="mx-auto mb-6 w-full max-w-page px-gutter">
      <Banner tone="neutral">{t(result)}</Banner>
    </div>
  );
}
