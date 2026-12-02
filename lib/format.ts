// Display formatting for the UI. Europe/Stockholm; Swedish by default, English (en-GB) when the
// UI is in English. Pure functions (tested).

import { defaultLocale, intlTag, type Locale } from "@/lib/i18n/config";
import { translator } from "@/lib/i18n/translator";

const TZ = "Europe/Stockholm";

/** "24 nov 2026 kl. 18:05" style (en: "24 Nov 2026 at 18:05"), for meeting lists. */
export function formatDateTime(iso: string, locale: Locale = defaultLocale): string {
  const date = new Date(iso);
  const day = date.toLocaleDateString(intlTag(locale), { timeZone: TZ, day: "numeric", month: "short", year: "numeric" });
  const time = formatClock(iso, locale);
  return translator(locale)("format.dateAtTime", { day: day.replace(".", ""), time });
}

/** "18:05" in Stockholm time (24-hour in both languages). */
export function formatClock(iso: string, locale: Locale = defaultLocale): string {
  return new Date(iso).toLocaleTimeString(intlTag(locale), { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

/** Meeting timer: "04:09" under an hour, "1:02:09" from an hour. Negative input counts as 0. */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/** "45 min", "1 h 12 min", "2 h" — for durations of finished meetings. Under a minute → "under 1 min". */
export function formatDuration(seconds: number, locale: Locale = defaultLocale): string {
  if (seconds < 60) return translator(locale)("format.underAMinute");
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

/** Whole minutes between two instants (floored, never negative). */
export function minutesBetween(fromIso: string, to: Date = new Date()): number {
  return Math.max(0, Math.floor((to.getTime() - new Date(fromIso).getTime()) / 60000));
}

/**
 * Swedish plural helper: plural(1, "person", "personer") → "1 person". For text that stays
 * Swedish (Docs); UI copy uses ICU plurals in the catalogs instead.
 */
export function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * The newest end of a growing text: the last `max` characters, cut at a word boundary and
 * prefixed with "…". Live partials grow at the end, so the end is what matters.
 */
export function tailText(text: string, max = 160): string {
  const clean = text.trim();
  if (clean.length <= max) return clean;
  const tail = clean.slice(-max);
  const space = tail.indexOf(" ");
  return `…${space > 0 && space < 30 ? tail.slice(space + 1) : tail}`;
}

/** "nyss", "för 1 min sedan", "för 12 min sedan" — how long ago the notes were written. */
export function formatAgo(minutes: number, locale: Locale = defaultLocale): string {
  const m = Math.max(0, Math.floor(minutes));
  return translator(locale)("format.ago", { minutes: m });
}

/** "tis 24 nov · 19:00", with the year only when it isn't `now`'s year. For meeting lists. */
export function formatMeetingDate(iso: string, now: Date = new Date(), locale: Locale = defaultLocale): string {
  const date = new Date(iso);
  const year = (d: Date) => d.toLocaleDateString("sv-SE", { timeZone: TZ, year: "numeric" });
  const sameYear = year(date) === year(now);
  const day = date
    .toLocaleDateString(intlTag(locale), { timeZone: TZ, weekday: "short", day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }) })
    .replace(/\./g, "")
    .replace(/,/g, "");
  return `${day} · ${formatClock(iso, locale)}`;
}

/** Big counts with a narrow no-break space as thousands separator: "1 284". */
export function formatCount(n: number, locale: Locale = defaultLocale): string {
  if (locale === "en") return new Intl.NumberFormat("en-GB").format(n);
  return new Intl.NumberFormat("sv-SE").format(n).replace(/[\s  ]/g, " ");
}

/** "2026-12": the Stockholm month an instant falls in (the Möten tab groups its cards by it). */
export function monthKey(iso: string): string {
  return new Date(iso).toLocaleDateString("sv-SE", { timeZone: TZ, year: "numeric", month: "2-digit" }).slice(0, 7);
}

/** "December 2026" (en: "December 2026"): a month header, in Stockholm time. */
export function formatMonth(iso: string, locale: Locale = defaultLocale): string {
  const s = new Date(iso).toLocaleDateString(intlTag(locale), { timeZone: TZ, month: "long", year: "numeric" });
  return s.charAt(0).toLocaleUpperCase(intlTag(locale)) + s.slice(1);
}

/** "tis 24 nov" (the year only when it isn't `now`'s year): a day without a time (imported protocols). */
export function formatDay(day: string, now: Date = new Date(), locale: Locale = defaultLocale): string {
  return formatMeetingDate(`${day}T12:00:00.000Z`, now, locale).replace(/ · .*$/, "");
}
