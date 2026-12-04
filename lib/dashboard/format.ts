// Display text for the org Översikt. Europe/Stockholm; Swedish unless told otherwise. Pure.

import { defaultLocale, intlTag, type Locale } from "@/lib/i18n/config";

const TZ = "Europe/Stockholm";

/** "24 nov", with the year when it isn't `now`'s year ("24 nov 2025"). */
export function formatDay(iso: string, now: Date = new Date(), locale: Locale = defaultLocale): string {
  const d = new Date(iso);
  const year = (x: Date) => x.toLocaleDateString("sv-SE", { timeZone: TZ, year: "numeric" });
  return d
    .toLocaleDateString(intlTag(locale), { timeZone: TZ, day: "numeric", month: "short", ...(year(d) === year(now) ? {} : { year: "numeric" }) })
    .replace(/\./g, "");
}
