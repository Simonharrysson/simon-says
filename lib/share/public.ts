import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { NoteItemRow } from "@/lib/db/types";
import { buildDocument, type DocMeeting, type MeetingDocument } from "@/lib/document/model";
import { profileFor } from "@/lib/formats/store";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { publicDocument } from "./sanitize";
import { hashShareToken, isShareToken } from "./token";

// The public page's read (/p/<token>, 0094): server-only, with the service role, so there is no
// anon policy anywhere. A token that is malformed, unknown, revoked, past its end date, or whose
// meeting is gone gives null, all alike. What comes back is the protocol only: the meeting's own
// title, its date, who was there and the lines (lib/share/sanitize.ts strips every id). Never the
// transcript, the AI summary, speaking time, audio, source moments or anyone's address.

/** Lookups per IP and minute: plenty for people opening a link, nothing for guessing tokens. */
export const LOOKUPS_PER_MINUTE = 60;

export interface SharedMeeting {
  /** meetings.title as written, or null (the page then names it by its day). */
  title: string | null;
  startedAt: string;
  doc: MeetingDocument;
}

export interface PublicDeps {
  admin: () => SupabaseClient;
  now?: () => Date;
}

const defaultDeps: PublicDeps = { admin: supabaseAdmin };

/** The columns the protocol needs: no ids beyond the meeting's own (kept server-side), no Doc, no audio. */
const MEETING_COLUMNS = "id, started_at, ended_at, title, agenda_outline, agenda_labels, agenda_roles, layout, format_profile_id, org_id";

/** May this IP look up one more token now? Fixed one-minute windows (mcp_rate_take, 0060). */
export async function mayLookUp(ip: string, deps: PublicDeps = defaultDeps): Promise<boolean> {
  const { data, error } = await deps.admin().rpc("mcp_rate_take", { p_key: `share:${ip}`.slice(0, 200), p_limit: LOOKUPS_PER_MINUTE, p_seconds: 60 });
  if (error) throw new Error(`share: rate: ${error.message}`);
  return data === true;
}

export async function loadSharedMeeting(token: unknown, deps: PublicDeps = defaultDeps): Promise<SharedMeeting | null> {
  if (!isShareToken(token)) return null;
  const admin = deps.admin();
  const { data: link, error } = await admin
    .from("meeting_share_links")
    .select("meeting_id, revoked_at, expires_at")
    .eq("token_hash", hashShareToken(token))
    .maybeSingle();
  if (error) throw new Error(`share: link: ${error.message}`);
  if (!link || link.revoked_at) return null;
  if (link.expires_at && Date.parse(link.expires_at as string) <= (deps.now?.() ?? new Date()).getTime()) return null;

  const { data: m, error: e1 } = await admin.from("meetings").select(MEETING_COLUMNS).eq("id", link.meeting_id).maybeSingle();
  if (e1) throw new Error(`share: meeting: ${e1.message}`);
  if (!m) return null;
  const meeting = m as unknown as DocMeeting & { org_id: string; format_profile_id: string | null };
  const [rows, people, profile] = await Promise.all([
    admin.from("note_items").select("*").eq("meeting_id", meeting.id),
    // Only to write a task's owner as the protocol does ("Anna Berg"); never sent to the page.
    admin.from("people").select("id, name, role").eq("org_id", meeting.org_id),
    profileFor(meeting),
  ]);
  if (rows.error || people.error) throw new Error(`share: ${(rows.error ?? people.error)!.message}`);
  const doc = buildDocument({
    meeting,
    rows: (rows.data ?? []) as NoteItemRow[],
    profile,
    people: (people.data ?? []) as { id: string; name: string; role: string | null }[],
  });
  const title = typeof meeting.title === "string" && meeting.title.trim() ? meeting.title.trim() : null;
  return { title, startedAt: meeting.started_at, doc: publicDocument(doc) };
}
