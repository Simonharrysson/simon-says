import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { SharedMeetingView } from "@/components/share/SharedMeetingView";
import { meetingDayLabel } from "@/lib/home/tasks";
import { loadSharedMeeting } from "@/lib/share/public";
import { isShareToken } from "@/lib/share/token";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("document.share");
  // Generic on purpose: the meeting's title stays out of link previews.
  return { title: t("publicMetaTitle"), robots: { index: false, follow: false }, referrer: "no-referrer" };
}

/**
 * A meeting's protocol behind its read-only share link (0094): no sign-in, no cookie read, the
 * protocol only (lib/share/public.ts reads it server-side with the service role). Malformed,
 * unknown, revoked or gone: one quiet 404 ("Länken fungerar inte längre", ./not-found.tsx).
 * Headers (next.config.ts): no-store, no-referrer, noindex. No loading.tsx here, so the 404 is a
 * real status. Lookups per IP are limited in the proxy (429, lib/share/rate.ts). The token is never logged.
 */
export default async function SharedMeetingPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!isShareToken(token)) notFound();
  let shared: Awaited<ReturnType<typeof loadSharedMeeting>>;
  try {
    shared = await loadSharedMeeting(token);
  } catch (err) {
    console.error(`shared meeting: ${(err as Error).message}`.slice(0, 200));
    throw new Error("shared meeting: read failed");
  }
  if (!shared) notFound();
  const locale = (await getLocale()) === "en" ? "en" : "sv";
  const home = await getTranslations("home");
  // The canonical title: the meeting's own, else its day (as on the meeting page).
  const title = shared.title ?? home("meetingFallback", { day: meetingDayLabel(shared.startedAt, locale) });
  return <SharedMeetingView state="ok" title={title} doc={shared.doc} />;
}
