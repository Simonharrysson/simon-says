import { NextResponse, type NextRequest } from "next/server";
import { crossSite } from "@/lib/origin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { TEST_MAX_BYTES } from "@/lib/voice/consent";
import { readLimited } from "@/lib/voice/enrol";
import { testMyVoice } from "@/lib/voice/self-test";

export const dynamic = "force-dynamic";
// The identification takes a few seconds at pyannote; the request waits for it (at most ~40 s).
export const maxDuration = 60;

const noStore = { "cache-control": "no-store" };

/**
 * Konto → "Din röst" → "Testa": the signed-in user's own reading of three short sentences (≤ 22 s,
 * WebM/Opus or MP4), checked against their own voiceprint only. The clip is passed to pyannote and
 * dropped. Answers { outcome, confidence }, { outcome: "short" } (too little speech to judge) or
 * { error }.
 */
export async function POST(request: NextRequest) {
  // A voice sample only from this site's own page, never posted by another site with the cookies.
  if (crossSite(request.headers)) return NextResponse.json({ error: "forbidden" }, { status: 403, headers: noStore });
  const db = await createSupabaseServerClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401, headers: noStore });
  const length = Number(request.headers.get("content-length") ?? NaN);
  if (Number.isFinite(length) && length > TEST_MAX_BYTES) return NextResponse.json({ error: "bad_audio" }, { status: 413, headers: noStore });
  const bytes = await readLimited(request.body, TEST_MAX_BYTES);
  if (!bytes) return NextResponse.json({ error: "bad_audio" }, { status: 413, headers: noStore });
  const result = await testMyVoice(user.id, bytes);
  if (result.ok) {
    const { ok: _ok, ...verdict } = result;
    return NextResponse.json(verdict, { headers: noStore });
  }
  const status = { off: 503, no_voice: 409, bad_audio: 415, rate: 429, busy: 503, failed: 502 }[result.reason];
  return NextResponse.json({ error: result.reason }, { status, headers: noStore });
}
