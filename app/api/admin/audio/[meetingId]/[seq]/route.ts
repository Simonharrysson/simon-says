import { NextResponse, type NextRequest } from "next/server";
import { readAudioChunk } from "@/lib/admin/audio";
import { byteRange } from "@/lib/admin/audio-timeline";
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
  const headers: Record<string, string> = {
    ...noStore,
    "content-type": "audio/webm",
    "accept-ranges": "bytes",
    "x-content-type-options": "nosniff",
    ...(download ? { "content-disposition": `attachment; filename="mote-${meetingId.slice(0, 8)}-${seq.padStart(3, "0")}.webm"` } : {}),
  };
  // The player seeks with Range requests (a chunk is small, so it is sliced in memory).
  const range = byteRange(request.headers.get("range"), blob.size);
  if (range === "invalid") return new Response(null, { status: 416, headers: { ...noStore, "content-range": `bytes */${blob.size}` } });
  if (range) {
    const [start, end] = range;
    return new Response(blob.slice(start, end + 1), {
      status: 206,
      headers: { ...headers, "content-range": `bytes ${start}-${end}/${blob.size}`, "content-length": String(end - start + 1) },
    });
  }
  return new Response(blob, { headers: { ...headers, "content-length": String(blob.size) } });
}
