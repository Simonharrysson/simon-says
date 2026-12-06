import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { switchAccount } from "@/app/login/actions";
import { AppSignInView } from "@/components/desktop/AppSignInView";
import { PublicShell } from "@/components/views/PublicShell";
import { validChallenge } from "@/lib/mcp/oauth";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";
export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("login"))("appMetaTitle"), robots: { index: false, follow: false } };
}

/**
 * "Logga in i appen" (0103): the Mac app opens this page in the system browser (Google refuses
 * embedded web views) with `?c=<PKCE challenge>`. Signed out: the normal sign-in first, back here
 * after. Signed in: "Logga in i Simon Says-appen som <email>?" and a button. Nothing happens
 * without the press, so a link someone else sent can't mint a code on its own.
 */
export default async function AppSignInPage({ searchParams }: { searchParams: Promise<{ c?: string }> }) {
  const { c } = await searchParams;
  const challenge = typeof c === "string" && validChallenge(c) ? c : null;
  const here = challenge ? `/appen/logga-in?c=${challenge}` : "/appen/logga-in";
  const db = await createSupabaseServerClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(here)}`);
  return (
    <PublicShell signedIn>
      <AppSignInView challenge={challenge} email={user.email ?? ""} next={here} switchAccount={switchAccount} />
    </PublicShell>
  );
}
