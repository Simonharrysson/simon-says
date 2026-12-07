import type { Metadata } from "next";
import { Suspense } from "react";
import { getLocale, getTranslations } from "next-intl/server";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { HomeColumn, HomeView } from "@/components/home/HomeView";
import { MeetingSearch } from "@/components/home/MeetingSearch";
import { PageHeader } from "@/components/ui/PageHeader";
import { Banner } from "@/components/ui/Banner";
import { toLocale } from "@/lib/i18n/config";
import { loginError } from "@/lib/ui/messages";
import { SkeletonPanel } from "@/components/ui/PageSkeleton";
import { Skeleton } from "@/components/ui/skeleton";
import { loadHome } from "@/lib/home/load";
import { stockholmDay } from "@/lib/home/tasks";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { Fresh } from "@/components/views/Fresh";
import { VOICE_NUDGE_COOKIE, voiceNudgeDue } from "@/lib/voice/nudge";

export const dynamic = "force-dynamic";
export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("home"))("metaTitle") };
}

/**
 * Hem: the page after sign-in. Sök och Fråga across the user's meetings (0101), Mina uppgifter (the user's open tasks in every förening and
 * Privat) and the latest meetings. A brand-new user (no förening, nothing in Privat) goes to
 * Föreningar instead, where they create or join one. The title is in the first HTML; the
 * tasks and meetings stream in under it.
 */
export default async function HomePage({ searchParams }: { searchParams: Promise<{ fel?: string }> }) {
  // Stamped before any read: a copy is never taken for newer than its data (Freshness.tsx).
  const renderedAt = Date.now();
  const t = await getTranslations("home");
  // The Mac app's sign-in was refused while it was still signed in (app/api/desktop/auth/redeem).
  const appError = (await searchParams).fel === "app" ? loginError("app", toLocale(await getLocale())) : null;
  return (
    <>
      <Fresh renderedAt={renderedAt} />
      <HomeColumn>
        <PageHeader title={t("title")} />
        {appError && (
          <Banner tone="warning" title={appError.title} className="mb-4">
            {appError.text}
          </Banner>
        )}
        {/* Sök och Fråga (0101): in the first HTML, above the tasks that stream in. */}
        <div className="mb-4">
          <MeetingSearch />
        </div>
        <Suspense fallback={<HomeSkeleton />}>
          <HomeContent />
        </Suspense>
      </HomeColumn>
    </>
  );
}

async function HomeContent() {
  const db = await createSupabaseServerClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) redirect("/login?next=/hem");
  const dismissed = (await cookies()).get(VOICE_NUDGE_COOKIE)?.value === "0";
  const [data, voiceNudge] = await Promise.all([
    loadHome(db, user.id, { and: (await getTranslations("org"))("titleAnd") }),
    voiceNudgeDue(db, user.id, dismissed),
  ]);
  if (data.brandNew) redirect("/orgs");
  return (
    <HomeView
      bare
      tasks={data.tasks}
      recent={data.recent}
      unlinked={data.unlinked}
      docs={data.docs}
      today={stockholmDay(new Date())}
      approvals={data.approvals}
      voiceNudge={voiceNudge}
    />
  );
}

/** Mina uppgifter (heading, intro, filters, Visa klara, count, list) and Senaste mötena while they load. */
function HomeSkeleton() {
  return (
    <>
      <div className="flex flex-col gap-4" aria-hidden="true">
        <div className="flex flex-col gap-2">
          <Skeleton className="h-6 w-36" />
          <Skeleton className="h-4 w-[min(30rem,90%)]" />
        </div>
        <div className="flex gap-2">
          <Skeleton className="h-8 w-16 rounded-md" />
          <Skeleton className="h-8 w-20 rounded-md" />
          <Skeleton className="h-8 w-28 rounded-md" />
        </div>
        <Skeleton className="h-6 w-28 rounded-full" />
        <Skeleton className="h-4 w-40" />
        <SkeletonPanel rows={3} titleWidth="w-28" />
      </div>
      <div className="mt-6">
        <SkeletonPanel rows={4} titleWidth="w-36" />
      </div>
    </>
  );
}
