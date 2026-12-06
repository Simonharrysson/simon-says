import { NextResponse, type NextRequest } from "next/server";
import { crossSite } from "@/lib/origin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { ENROL_MAX_BYTES } from "@/lib/voice/consent";
import { enrolVoice, readLimited } from "@/lib/voice/enrol";

export const dynamic = "force-dynamic";
// The voiceprint takes a few seconds at pyannote; the request waits for it (at most ~40 s).
export const maxDuration = 60;

const noStore = { "cache-control": "no-store" };

/**
 * Konto → "Din röst" (Röster, 0081): the signed-in user's own reading of the sentences, as one
 * WebM/Opus (or MP4) file of at most ~28 s. Header x-voice-consent: the consent version the user
 * ticked (must be the current one). The recording is passed to pyannote and dropped; only the
 * encrypted voiceprint is kept. Answers { ok } or { error }.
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
  if (Number.isFinite(length) && length > ENROL_MAX_BYTES) return NextResponse.json({ error: "bad_audio" }, { status: 413, headers: noStore });
  // Read only up to the limit: a longer body is refused mid-stream, never buffered whole.
  const bytes = await readLimited(request.body, ENROL_MAX_BYTES);
  if (!bytes) return NextResponse.json({ error: "bad_audio" }, { status: 413, headers: noStore });
  const result = await enrolVoice(user.id, bytes, request.headers.get("x-voice-consent") ?? "");
  if (result.ok) return NextResponse.json({ ok: true }, { headers: noStore });
  const status = { off: 503, consent: 400, bad_audio: 415, rate: 429, busy: 503, failed: 502 }[result.reason];
  return NextResponse.json({ error: result.reason }, { status, headers: noStore });
}
