import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { SharedMeetingView } from "@/components/share/SharedMeetingView";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("document.share");
  return { title: t("publicMetaTitle"), robots: { index: false, follow: false }, referrer: "no-referrer" };
}

/** Too many share-link lookups from one IP (0094): the proxy rewrites here with status 429. */
export default function SharedMeetingSlowPage() {
  return <SharedMeetingView state="slow" />;
}
