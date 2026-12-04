import "server-only";
import { getEnv } from "@/lib/env";
import { supabaseAdmin } from "@/lib/supabase/admin";

// The secret channel names a viewer listens on (0100_realtime.sql). Handed out ONLY after the
// viewer's own read passed (the document read: may see the meeting; the speakers read with
// transcript access: may see the live topic). The browser listens anonymously (anon key) on a
// public Broadcast channel by that name: no login token ever reaches JS. The topics rotate when
// someone may lose access.

/** What the browser needs to listen: the project URL, the public anon key, the topic(s). */
export interface SignalChannels {
  url: string;
  key: string;
  /** Notes and the meeting row: whoever may read the meeting. */
  doc: string;
  /** Speakers, transcript lines, corrections: only someone with transcript access. */
  live?: string;
}

/** The meeting's topics for a viewer already allowed to see it; null on any failure (the page polls). */
export async function signalChannels(meetingId: string, opts: { live: boolean }): Promise<SignalChannels | null> {
  try {
    const { data, error } = await supabaseAdmin().rpc("meeting_signal_topics_ensure", { p_meeting_id: meetingId });
    if (error) throw new Error(error.message);
    const row = (Array.isArray(data) ? data[0] : data) as { doc_topic?: string; live_topic?: string } | null;
    if (!row?.doc_topic || !row.live_topic) return null;
    const env = getEnv();
    return { url: env.SUPABASE_URL, key: env.SUPABASE_ANON_KEY, doc: row.doc_topic, ...(opts.live ? { live: row.live_topic } : {}) };
  } catch (err) {
    console.error(`realtime topics: ${(err as Error).message}`.slice(0, 200));
    return null;
  }
}
