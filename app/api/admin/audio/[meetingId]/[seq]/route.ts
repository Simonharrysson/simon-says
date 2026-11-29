import { NextResponse, type NextRequest } from "next/server";
import { readAudioChunk } from "@/lib/admin/audio";
import { mayOpenAdmin } from "@/lib/admin/gate";
import { getEnv } from "@/lib/env";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const noStore = { "cache-control": "no-store, private" };
const notFound = () => NextResponse.json({ error: "not_found" }, { status: 404, headers: noStore });

/**
 * One saved audio chunk (0079) for the Simon Says team (ADMIN_EMAILS) only: played on
 * /admin/ljud/<meeting>, or downloaded with `?ladda=1`. Everyone else, signed in or not, gets the
 * same 404 as any unknown path. The bytes are proxied (no signed URL ever leaves the server).
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ meetingId: string; seq: string }> }) {
  const { meetingId, seq } = await params;
  const db = await createSupabaseServerClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user || !mayOpenAdmin(user.email, getEnv())) return notFound();
  if (!/^\d{1,4}$/.test(seq)) return notFound();
  const blob = await readAudioChunk(user.email, meetingId, Number(seq));
  if (!blob) return notFound();
  const download = request.nextUrl.searchParams.get("ladda") === "1";
  return new Response(blob, {
    headers: {
      ...noStore,
      "content-type": "audio/webm",
      "content-length": String(blob.size),
      "x-content-type-options": "nosniff",
      ...(download ? { "content-disposition": `attachment; filename="mote-${meetingId.slice(0, 8)}-${seq.padStart(3, "0")}.webm"` } : {}),
    },
  });
}
