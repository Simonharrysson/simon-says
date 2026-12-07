import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { AdminView } from "@/components/admin/AdminView";
import { loadAudioMeetings } from "@/lib/admin/audio";
import { mayOpenAdmin } from "@/lib/admin/gate";
import { loadAdminDashboard } from "@/lib/admin/load";
import { getEnv } from "@/lib/env";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { Fresh } from "@/components/views/Fresh";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("admin"))("metaTitle"), robots: { index: false, follow: false } };
}

/**
 * Insikter: the internal dashboard for the Simon Says team (ADMIN_EMAILS). Linked from nowhere;
 * everyone else gets a 404 (the proxy answers it with the status; this page and its loader check
 * again). Counts and org names, read with the service role (migration 0064), and the latest
 * meetings with saved audio (0079), each opening its player beside the transcript (/admin/ljud).
 */
export default async function AdminPage() {
  // Stamped before any read: a copy is never taken for newer than its data (Freshness.tsx).
  const renderedAt = Date.now();
  const db = await createSupabaseServerClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user || !mayOpenAdmin(user.email, getEnv())) notFound();
  const [{ overview, orgs }, audio] = await Promise.all([loadAdminDashboard(user.email), loadAudioMeetings(user.email)]);
  return (
    <>
      <Fresh renderedAt={renderedAt} />
      <AdminView overview={overview} orgs={orgs} audio={audio} updatedAt={new Date().toISOString()} />
    </>
  );
}
