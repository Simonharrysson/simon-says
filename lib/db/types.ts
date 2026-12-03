// Row types mirroring supabase/migrations/0002_core.sql. Timestamps are ISO strings as
// PostgREST returns them; `numeric` arrives as a number.
// SegmentRow comes with the segments table, after the Task 0 spike.

export type OrgRole = "admin" | "member";
/** 0037: missed = people not at the meeting (default), all, selected = ticked people, off. */
export type SummaryMode = "missed" | "all" | "selected" | "off";
export type SummaryState = "sending" | "sent" | "partial" | "none" | "uncertain" | "no_notes" | "off" | "test" | "before" | "failed";
export type MeetingStatus = "live" | "ending" | "done" | "abandoned";
export type NoteSection = "decision" | "action" | "now" | "attendees" | "note";
export type NoteKind = "decision" | "task" | "note" | "attendee" | "now";
/**
 * The Må-runda (check-in round) was removed (2026-12): nothing writes a "checkin" role any more.
 * Old meetings started with Må-runda hiding on may still store "checkin" in `agenda_roles`: rows
 * and labels under that item stay hidden everywhere (lib/meetings/legacy-checkin.ts). A saved
 * format or agenda with a "Må-runda" item is a plain agenda item.
 */
export type ItemRole = "procedural" | "followup" | "other" | "topic";

export function kindOfSection(section: NoteSection): NoteKind {
  if (section === "action") return "task";
  if (section === "attendees") return "attendee";
  return section;
}

export function sectionOfKind(kind: NoteKind): NoteSection {
  if (kind === "task") return "action";
  if (kind === "attendee") return "attendees";
  return kind;
}
export type MeetingEventKind =
  | "tick_ok"
  | "tick_failed"
  | "tick_conflict"
  | "doc_paused"
  | "reconnect"
  | "consent"
  | "alarm"
  | "started"
  | "ended"
  | "abandoned"
  | "resumed"
  | "test_started"
  | "paused"
  | "unpaused"
  | "name_round"
  | "final_without_claude"
  | "agenda_anchored"
  | "format_learned"
  | "followup_prefilled"
  | "summary"
  | "end_tasks"
  | "task_setting"
  | "invites"
  | "tip";

/** 0045: a förening (the default), the user's own Privat space, or (later) a company. */
export type SpaceKind = "forening" | "privat" | "foretag" | "annat";

export interface OrgRow {
  id: string;
  name: string;
  invite_code: string;
  show_on_status: boolean;
  share_transcript: boolean;
  meeting_folder_id?: string | null;
  /** 0030: the folder's name as picked; null when unknown. The förening's text: never logged. */
  meeting_folder_name?: string | null;
  /** 0035: when the logo (storage org-logos/<id>/logo) was last set; null = no logo. */
  logo_updated_at?: string | null;
  /** 0071: the logo's width / height (PR #67's wide tiles). Unused since 0076: every icon is square. */
  logo_aspect?: number | null;
  /** 0076: when the icon's original (storage org-icon-originals/<id>/original) was stored; null = none. */
  icon_original_at?: string | null;
  /** 0076: the crop the icon was cut with ({cx, cy, zoom}, lib/orgs/icon.ts). */
  icon_crop?: unknown;
  /** 0076: the icon's background: 'transparent' or '#rrggbb'. */
  icon_bg?: string | null;
  /** 0035: the förening's own Styrelsemöte / Årsmöte formats (from the stadgar), used by Förbered möte. */
  styrelse_format_id?: string | null;
  arsmote_format_id?: string | null;
  /** 0037: who gets the summary e-mail after a meeting (lib/summaries). */
  summary_mode?: SummaryMode;
  /** 0044: "Om oss" (plain text, ≤ 600) and links (https, canonical: lib/orgs/profile.ts); null = not set. */
  about?: string | null;
  website_url?: string | null;
  facebook_url?: string | null;
  instagram_url?: string | null;
  /** 0049: "Kräv vem, när och klart när" for tasks (default true). */
  require_task_fields?: boolean;
  /** 0067: the growth loop's invite mail to attendees without an account (default on). */
  invite_attendees?: boolean;
  /** 0046: the förening's meeting calendar (Google id, name as chosen, title filter); null = none. Never logged. */
  calendar_id?: string | null;
  calendar_name?: string | null;
  calendar_filter?: string | null;
  /** 0045: the kind of space; absent on rows read before 0045 (= förening). */
  kind?: SpaceKind;
  /** 0054/0072: the tree module (who sees what). On by default for a Företag and "annat", opt-in for a förening. */
  groups_enabled?: boolean;
  /** 0074: where the meeting documents live ("Ladda upp": `simon_says`, no Google Doc); absent before 0074 (= drive). */
  doc_mode?: "drive" | "simon_says";
  /** 0094: "Spara i Google Docs": the final protocol is copied once into a Doc in the meeting folder. Off by default. */
  google_export?: boolean;
  /** 0084: Mötesspråk (sv, en, auto); null/absent = the starter's language. */
  meeting_language?: "sv" | "en" | "auto" | null;
  /** 0072: the Kunder module (off by default). */
  customers_enabled?: boolean;
  /** 0072: the stadgar module (a förening only; on by default). */
  stadgar_enabled?: boolean;
  created_by: string | null;
  created_at: string;
}

export interface OrgMemberRow {
  org_id: string;
  user_id: string;
  role: OrgRole;
  joined_at: string;
}

export interface PersonRow {
  id: string;
  org_id: string;
  name: string;
  member_user_id: string | null;
  role?: string | null;
  /** 0035: invite e-mail (admins set it; links the person to the member with that address). */
  email?: string | null;
  /** 0035: voice consent recorded for the coming voice feature (when, by whom). */
  voice_consent_at?: string | null;
  voice_consent_by?: string | null;
  /** 0051: when the member linked themselves to this person ("Nyss kopplad" for the admins). */
  self_linked_at?: string | null;
  /** 0037: ticked for summary_mode 'selected' (only through set_summary_settings). */
  summary_selected?: boolean;
  /** 0037: set when the linked member was removed (or deleted their account); no e-mail by the old address. */
  summary_removed_at?: string | null;
}

export interface MeetingRow {
  id: string;
  org_id: string;
  started_by: string | null;
  /** 0070: the förening's Drive account (its google_sub) that made the Doc; null/absent: the starter's grant. */
  drive_account_sub?: string | null;
  /**
   * The meeting's Google Doc. Typed as always set because every Doc code path needs it; a Privat
   * recording without a Doc (0045) has null here and never reaches that code: check with
   * `isDocless()` (lib/privat/docless.ts) first.
   */
  doc_id: string;
  notes_tab_id: string;
  transcript_tab_id: string | null;
  header_range: string | null;
  /** The header line the service last wrote (migration 0006); null = unknown. */
  header_rendered: string | null;
  section_ranges: Record<string, unknown>;
  status: MeetingStatus;
  consent_confirmed_at: string | null;
  started_at: string;
  ended_at: string | null;
  last_heartbeat_at: string | null;
  last_tick_at: string | null;
  last_tick_ok_at: string | null;
  failed_ticks: number;
  tick_lease_until: string | null;
  doc_paused_at: string | null;
  current_el_session_id: string | null;
  /** The notes id counter (`n<k>`) for the next new item (migration 0010, Ruling 19). */
  notes_next_id?: string | null;
  /** Highest transcript tick_no already sent to Claude (migration 0010). */
  notes_sent_tick?: number;
  /** Owner of the current tick lease (migration 0010). */
  tick_lease_id?: string | null;
  /** Status the meeting gets once its final pass went through (Ruling 27). */
  end_status?: "done" | "abandoned" | null;
  /** End attempts so far (the cron retries up to 3). */
  end_attempts?: number;
  /** A running end attempt's lock. */
  end_lease_until?: string | null;
  agenda_doc?: boolean;
  format_profile_id?: string | null;
  layout?: "v1" | "format";
  is_test?: boolean;
  agenda_roles?: Record<string, ItemRole>;
  /**
   * LEGACY (0023): no longer written. An old meeting's stored window is still skipped in what the
   * notes engine and the summary read, and by the 0069 transcript_moment_lines RPC, so lines once
   * hidden as Må-runda stay hidden (lib/meetings/legacy-checkin.ts).
   */
  checkin_window?: unknown;
  /** `ag-<n>` → the agenda item's label, safe labels only (migration 0028, org dashboard). */
  agenda_labels?: Record<string, string>;
  /** 0037: null = summary not handled yet; else why it is done. */
  summary_state?: SummaryState | null;
  summary_at?: string | null;
  /** 0049: the Avsluta dialog's answers, applied by the final pass (lib/notes/tasks.ts). */
  task_answers?: unknown;
  /** 0046: the calendar event the meeting matched at start ({ title, expected, declined }: lib/calendar/events.ts). */
  calendar_event?: unknown;
  /** 0045: the Privat context the recording belongs to. */
  context_id?: string | null;
  /** 0048: the short title the final notes pass gave (lib/meetings/title.ts). */
  title?: string | null;
  /** 0058: 'room' (the laptop's mic) or 'call' (a video call's tab audio + the mic). */
  capture_source?: "room" | "call";
  /** 0091: the agenda items in Doc order with their full labels (the tick keeps it); the app's document headings. */
  agenda_outline?: AgendaOutlineItem[] | null;
  /** 0094: a Testmöte replaying the fictional club (its people are the fixture's, Ruling 38). */
  test_fixture?: boolean;
  /** 0094: the one Google Docs export at the end (never `doc_id`: that is a live Doc). */
  google_export_status?: "pending" | "done" | "failed" | null;
  google_export_doc_id?: string | null;
  google_export_at?: string | null;
}

/** One agenda item of `meetings.agenda_outline` (0091). */
export interface AgendaOutlineItem {
  key: string;
  label: string;
  role: ItemRole;
  /** 0096: the note the item was prepared with (Förbered möte), shown under its heading. */
  note?: string;
}

/** Every ElevenLabs session the server minted. Usage: see `orgMonthSeconds`. */
export interface ElSessionRow {
  id: string;
  meeting_id: string;
  started_at: string;
  max_seconds: number;
  closed_at: string | null;
}

export interface MeetingEventRow {
  id: number;
  meeting_id: string;
  at: string;
  kind: MeetingEventKind;
  detail: Record<string, unknown>;
}

export interface SpeakerMapRow {
  meeting_id: string;
  el_session_id: string;
  speaker_label: string;
  person_id: string | null;
  display_name: string;
  needs_confirm: boolean;
}

export interface NoteItemRow {
  meeting_id: string;
  id: string;
  section: NoteSection;
  text: string;
  owner: string | null;
  due: string | null;
  locked: boolean;
  deleted_by_human: boolean;
  last_rendered_text: string | null;
  range_name: string | null;
  position: number;
  kind?: NoteKind | null;
  anchor?: string | null;
  done?: boolean;
  owner_person_id?: string | null;
  carried_from_meeting?: string | null;
  carried_from_id?: string | null;
  copy_of?: string | null;
  /** 0049: "Klart när": the measurable result that makes the task done; null = not said. */
  done_when?: string | null;
  /** 0049: `due` as a date (YYYY-MM-DD) when it names one; carried tasks keep their source's. */
  due_date?: string | null;
  /** 0069: the transcript segments it was said in (lib/notes/sources.ts); null = unknown. */
  source_segment_ids?: string[] | null;
  /** 0069: the first source's meeting-relative start (ms); null = unknown. */
  said_at_ms?: number | null;
  /**
   * 0091: when a person last edited, added, ticked or deleted this line in the app (null: never).
   * Such a row is locked and its stored fields are the truth (a Doc-edited locked row's truth is
   * its paragraph); the notes engine and the tick's save never overwrite or drop it.
   */
  edited_at?: string | null;
  /** 0091: who made that edit. */
  edited_by?: string | null;
  /** 0091: who ticked the task done in the app (null: not ticked there, or unticked). */
  done_by?: string | null;
  /** 0090: the owner the server set from the owner's own words; inferred while owner equals it. */
  owner_inferred?: string | null;
}

export interface UsageDailyRow {
  org_id: string;
  day: string;
  seconds: number;
  claude_input_tokens: number;
  claude_output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  usd: number;
}
