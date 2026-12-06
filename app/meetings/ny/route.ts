import { NextResponse } from "next/server";
import { appOrigin } from "@/lib/origin";
import { ensurePrivatSpace } from "@/lib/privat/space";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * "Nytt möte" without a förening (the Mac app's ⌘N and its menu-bar "Starta inspelning" outside a
 * förening page): the start screen of the person's Privat space (created on first use, as /privat
 * does). Signed out: the sign-in first, back here after.
 */
export async function GET() {
  const origin = appOrigin();
  const db = await createSupabaseServerClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return NextResponse.redirect(`${origin}/login?next=${encodeURIComponent("/meetings/ny")}`);
  try {
    return NextResponse.redirect(`${origin}/meetings/ny/${await ensurePrivatSpace(db)}`);
  } catch (err) {
    console.error(`meetings/ny: ${(err as Error).message}`.slice(0, 200));
    return NextResponse.redirect(`${origin}/privat`);
  }
}
