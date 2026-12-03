import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { SharedMeetingView } from "@/components/share/SharedMeetingView";
import { meetingDayLabel } from "@/lib/home/tasks";
import { loadSharedMeeting, mayLookUp } from "@/lib/share/public";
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
 * real status. The token is never logged.
 */
export default async function SharedMeetingPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!isShareToken(token)) notFound();
  const h = await headers();
  const ip = h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip") || "unknown";
  let shared: Awaited<ReturnType<typeof loadSharedMeeting>>;
  try {
    if (!(await mayLookUp(ip))) return <SharedMeetingView state="slow" />;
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
