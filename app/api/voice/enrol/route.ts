import { NextResponse, type NextRequest } from "next/server";
import { crossSite } from "@/lib/origin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { ENROL_MAX_BYTES } from "@/lib/voice/consent";
import { enrolVoice, readLimited } from "@/lib/voice/enrol";

export const dynamic = "force-dynamic";
// The voiceprint is made here, by the speaker model (lib/voice/embed.ts): a few seconds.
export const maxDuration = 60;

const noStore = { "cache-control": "no-store" };

/**
 * Konto → "Din röst" (Röster, 0081/0105): the signed-in user's own reading of the sentences, at
 * most ~28 s, as 16 kHz mono WAV (the browser decodes its own recording). Header x-voice-consent:
 * the consent version the user ticked (must be the current one). The voiceprint is made in this
 * function and the recording dropped; only the encrypted voiceprint is kept. Answers { ok } or { error }.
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
  const status = { off: 503, consent: 400, bad_audio: 415, short: 422, rate: 429, failed: 500 }[result.reason];
  return NextResponse.json({ error: result.reason }, { status, headers: noStore });
}
