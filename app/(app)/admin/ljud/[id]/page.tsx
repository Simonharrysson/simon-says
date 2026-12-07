import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { MeetingAudioView } from "@/components/admin/MeetingAudioView";
import { loadMeetingAudio } from "@/lib/admin/audio";
import { mayOpenAdmin } from "@/lib/admin/gate";
import { getEnv } from "@/lib/env";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { Fresh } from "@/components/views/Fresh";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("admin"))("audioMetaTitle"), robots: { index: false, follow: false } };
}

/**
 * One meeting's saved audio (0079) beside its transcript, for the Simon Says team (ADMIN_EMAILS)
 * only. Everyone else gets a 404 (the proxy answers it for /admin/*; this page and its loader
 * check again). Read with the service role.
 */
export default async function AdminMeetingAudioPage({ params }: { params: Promise<{ id: string }> }) {
  // Stamped before any read: a copy is never taken for newer than its data (Freshness.tsx).
  const renderedAt = Date.now();
  const { id } = await params;
  const db = await createSupabaseServerClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user || !mayOpenAdmin(user.email, getEnv())) notFound();
  const data = await loadMeetingAudio(user.email, id);
  if (!data) notFound();
  return (
    <>
      <Fresh renderedAt={renderedAt} />
      <MeetingAudioView data={data} />
    </>
  );
}
