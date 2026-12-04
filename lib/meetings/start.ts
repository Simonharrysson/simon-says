import "server-only";
import { testPeople } from "@/lib/testmeeting/fixture";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { carriedForMeeting, previousMeeting, userReadsProtocol, userSeesMeeting, type CarryScope } from "@/lib/agenda/followup";
import { importedOpenRows, startImportSource } from "@/lib/prepare/carry-source";
import { latestSharedProtocol, protocolTasks } from "@/lib/prepare/protocol-source";
import { localDate, meetingTitle } from "@/lib/docs/create";
import { logEvent } from "@/lib/db/events";
import { getOrg, myRole } from "@/lib/db/orgs";
import type { ItemRole, MeetingEventKind, MeetingRow, NoteItemRow } from "@/lib/db/types";
import { parseProfile, type FormatProfile } from "@/lib/formats/schema";
import { skeletonOutline } from "@/lib/formats/skeleton";
import { STANDARD } from "@/lib/formats/standard";
import { ensureStandardRow, orgDefaultFormat } from "@/lib/formats/store";
import { MAX_STARTS_PER_HOUR } from "@/lib/limits";
import { APP_TOPICS_KEY } from "@/lib/notes/topics";
import type { RolePerson } from "@/lib/people/roles";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { withGoalItems } from "@/lib/prepare/goals";
import { goalTitles } from "@/lib/prepare/goals-load";
import type { MeetingCalendarEvent } from "@/lib/calendar/events";
import { attendeesForCall, calendarSnapshotForStart, foretagEventById, foretagEventNow } from "@/lib/calendar/load";
import { saveCallGuests } from "@/lib/names/channels";
import { isUuid } from "@/lib/db/ids";
import { privatTitle } from "@/lib/privat/format";
import { isPrivat } from "@/lib/privat/space";
import { doclessStartOptions, startsDocless } from "@/lib/orgs/doc-mode";
import { customerForEvent, planForetagStart, saveAttendees, type ForetagStart } from "@/lib/foretag/start";
import { orgModules } from "@/lib/orgs/modules";
import { hasTree } from "@/lib/foretag/tree";
import { prepFitsAudience, prepIsForMeeting, prepOutline, type MeetingPrep } from "@/lib/prep/model";
import { carriesImports, carryScope } from "@/lib/agenda/carry-scope";
import { prepById } from "@/lib/prep/store";

export type { StandardKind } from "@/lib/formats/standard";
import type { StandardKind } from "@/lib/formats/standard";

export interface StartOptions {
  /**
   * A Testmöte replaying the fictional club (the Testmöte route's agenda mode only; never read from
   * a request body): its people are the fixture's, never the org's (Ruling 38, 0094 test_fixture).
   */
  testFixture?: boolean;
  /** Recorded from a video call (0058; the consent differs). Absent: the room. */
  captureSource?: "room" | "call";
  /** Before PR D: the förening's own agenda Doc. Ignored (no new meeting writes a Doc); kept so a stale page's request still parses. */
  agendaDocId?: string | null;
  /** A format_profiles row of this org (the start screen's override). */
  formatProfileId?: string | null;
  /** A standard format by kind (Testmöte, override): a non-default row equal to the constant. */
  formatKind?: StandardKind;
  /** Before PR D: a "Transkript" tab in the agenda Doc. Ignored, as `agendaDocId`. */
  transcriptInDoc?: boolean;
  /** Default: eventKind === "test_started". */
  isTest?: boolean;
  /** Before PR D: Simon Says created the agenda Doc. Ignored, as `agendaDocId`. */
  agendaCreatedByApp?: boolean;
  /**
   * A meeting in a format (not Enkel): the förening's goals ticked under "Mål att ta upp" (org_goals
   * ids, at most two; todo #12), added as topic items. Titles are re-read here.
   */
  goalIds?: string[];
  /**
   * The calendar event picked on the förening page ("Starta", todo #14). Re-read with the
   * starter's own grant; without it, the förening calendar's event happening now is used.
   */
  calendarEventId?: string;
  /**
   * The growth loop (0067): "Gäster utan konto får en sammanfattning från dig" at Starta. False:
   * nobody without an account is invited after this meeting. Default (absent): on.
   */
  inviteAttendees?: boolean;
  /**
   * A Privat space only (0045): the context the recording belongs to (required there).
   * `withDoc` ("Skriv även i ett Google-dokument") is ignored since PR D: the notes live in
   * note_items only and no Google call is made. Kept so a stale page's request still parses.
   */
  contextId?: string | null;
  withDoc?: boolean;
  /**
   * The tree only (a Företag 0050, a förening with groups 0054): the group the meeting is for (null
   * = the whole org) and "Privat möte" (only attendees and admins see it). The meeting follows
   * their audience (a Företag: Enkel, or the card's template; a förening keeps its format).
   */
  groupId?: string | null;
  private?: boolean;
  /** A Företag only: colleagues the starter ticked as attending the confirmed calendar event (`calendarEventId`). */
  attendeeIds?: string[];
  /**
   * Förbered möte, in the app (0096): the prepared agenda the meeting starts from (a förening's
   * real meeting). Re-read with the starter's own client (RLS: only one they can see), never a
   * used one; its items become the meeting's outline (notes and all), goals included.
   */
  prepId?: string;
  /**
   * "Skriv inte i protokollet" (before PR D: this meeting writes no Google Doc). Ignored since PR D:
   * no new meeting writes a Doc. Kept so a stale page's request still parses.
   */
  docMode?: "none";
}

export type StartResult =
  | {
      ok: true;
      meetingId: string;
      /** Always "" since PR D (no new meeting has a Google Doc); kept for the routes and pages. */
      docUrl: string;
      orgName: string;
      title: string;
      /** No Doc is shared: always 0. */
      shareFailed: number;
      /** No Doc: always "own_folder" (the field the page reads only when a Doc missed the folder). */
      docPlace: "meeting_folder" | "own_folder" | "agenda";
      /** No Doc: always false. */
      missedMeetingFolder: boolean;
      /** No agenda Doc: always false. */
      agenda: boolean;
      /** No Doc: always empty. */
      appended: string[];
      /** Open tasks of the previous meeting pre-filled under "Från förra veckan". */
      carried: number;
      /** Required items an agenda Doc lacked: no agenda Doc, always empty. */
      warnings: string[];
    }
  | { ok: false; error: string; status: number; message: string };

type Failure = Extract<StartResult, { ok: false }>;
const failed = (error: string, status: number, message: string): Failure => ({ ok: false, error, status, message });

/** What the meetings row records about the meeting's document (no Doc since PR D). */
interface DocSetup {
  sectionRanges: Record<string, unknown>;
  title: string;
  /** A format meeting: its agenda items in order and their roles. */
  outline?: { items: { key: string; label: string; role: ItemRole; note?: string }[]; roles: Record<string, ItemRole> };
}

/**
 * The shared start logic of "Starta möte" and "Testmöte" (consent and the kill switch are
 * checked by the caller). Logs `eventKind` ('started', or 'test_started' for Testmöte).
 *
 * PR D (spec 2026-12-02 "The protocol lives in Simon Says", decision 2): no start ever makes or
 * writes a Google Doc, nor talks to Google for one. The protocol is the in-app document: Standard
 * (Enkel) topic-led, any other template as its agenda items (the outline), a Privat recording flat.
 * Meetings started before keep their Doc until they end (the tick decides by `doc_id`).
 *
 * Every refusal (org, limits, format) comes before anything is written. After the atomic start
 * guard, a format meeting's "Från förra veckan" (the previous meeting's open tasks) is saved; a
 * failure there is logged and never fails the start.
 */
export async function startMeeting(
  supabase: SupabaseClient,
  user: { id: string; email?: string | null },
  orgId: string,
  eventKind: Extract<MeetingEventKind, "started" | "test_started"> = "started",
  opts: StartOptions = {},
): Promise<StartResult> {
  // As the user: RLS hides other people's orgs (404).
  const org = await getOrg(supabase, orgId);
  if (!org) return failed("not_found", 404, "Organisationen finns inte.");
  if ((await myRole(supabase, orgId)) === null) {
    return failed("not_member", 403, "Du är inte medlem i organisationen.");
  }
  // Kept apart: the Privat and Företag branches below replace `opts`.
  const captureSource = opts.captureSource === "call" ? "call" : "room";
  // Privat (0045): a context of this space is required; Enkel, never a Doc (`withDoc` from a stale
  // page is ignored, the notes live in Simon Says).
  const privat = isPrivat(org) ? await privatContext(orgId, opts.contextId) : null;
  if (isPrivat(org) && !privat) return failed("bad_context", 400, "Välj vad inspelningen gäller och försök igen.");
  if (privat) opts = { formatKind: "enkel", isTest: opts.isTest, contextId: privat.id };
  // Everything that needs a Doc (an agenda Doc, a transcript tab, "Skriv inte i protokollet") is
  // dropped here, never trusted from the page; who the meeting is for and its template stay.
  if (!privat && startsDocless(org)) opts = doclessStartOptions(opts);
  // The tree (Företag 0050, a förening with groups 0054): the group, Privat möte, attendees; a
  // Företag also its customer.
  let foretag: ForetagStart | null = null;
  const company = org.kind === "foretag";
  // Kunder (0072): the customer follows its own switch, with or without the tree.
  const customersOn = orgModules(org).customers;
  const readEvent = (company || customersOn) && eventKind === "started";
  let customerId: string | null = null;
  if (hasTree(org)) {
    const planned = await planForetagStart({
      orgId,
      user,
      groupId: opts.groupId,
      private: opts.private,
      calendarEventId: company || customersOn ? (opts.calendarEventId ?? null) : null,
      attendeeIds: company ? (opts.attendeeIds ?? []) : [],
      readCalendar: readEvent,
      customers: customersOn,
    });
    if (!planned.ok) return failed("bad_group", 400, "Gruppen finns inte längre. Ladda om sidan och välj igen.");
    foretag = planned.plan;
  } else if (customersOn && readEvent && opts.calendarEventId && opts.private !== true) {
    customerId = await customerForEvent({ orgId, userId: user.id, calendarEventId: opts.calendarEventId });
  }
  // A Företag (tree on or off): the template picked on the Nästa möte card (`?mall=`, re-checked
  // by resolveFormat), else Enkel; no goals. A Testmöte stays Enkel, as before.
  if (company) {
    const picked = eventKind === "started" ? (opts.formatProfileId ? { formatProfileId: opts.formatProfileId } : opts.formatKind ? { formatKind: opts.formatKind } : null) : null;
    opts = { isTest: opts.isTest, testFixture: opts.testFixture, ...(picked ?? { formatKind: "enkel" as const }), ...(opts.prepId ? { prepId: opts.prepId } : {}) };
  }

  // Förbered möte (0096): the prepared agenda, read as the starter (RLS), before anything is written.
  // Any org's real meeting but a Privat space's; never a Testmöte.
  let prep: MeetingPrep | null = null;
  if (opts.prepId && !privat && eventKind === "started") {
    const read = await prepById(supabase, orgId, opts.prepId);
    if (!read || read.used_at) return failed("prep_gone", 409, "Den förberedda dagordningen finns inte längre. Ladda om sidan och starta igen.");
    // The meeting it was prepared for: its calendar event, or its day (today). Never another one.
    if (!prepIsForMeeting(read, { calendarEventId: opts.calendarEventId ?? null, today: localDate(new Date()) })) {
      return failed("prep_other_meeting", 409, "Den förberedda dagordningen gäller ett annat möte. Starta utan den, eller förbered det här mötet.");
    }
    // Only a meeting for the same audience uses it (a whole-org agenda: a whole-org meeting, no
    // group, not a Privat möte, no customer); a narrower start runs on its template instead.
    if (prepFitsAudience(read, { groupId: foretag?.groupId ?? null, private: foretag?.private ?? false, customerId: foretag ? foretag.customerId : customerId })) prep = read;
    else console.info(`meetings: prep ${read.id} is for another audience; the template is used`);
  }

  // F14: the org's live meeting and the starter's limits are checked before anything is written.
  // A Företag runs several meetings at once (0050): only the starter's own limit applies there.
  // A förening (with groups too) keeps one at a time.
  const { data: active, error: activeError } = company
    ? { data: [], error: null }
    : await supabase
    .from("meetings")
    .select("id")
    .eq("org_id", orgId)
    .in("status", ["live", "ending"])
    .limit(1);
  if (activeError) throw new Error(`meetings: active check: ${activeError.message}`);
  if ((active ?? []).length > 0) {
    return failed("already_live", 409, "Ett möte pågår redan i organisationen. Avsluta det först.");
  }

  const limited = await startLimit(user.id);
  if (limited) return limited;

  // The calendar event this meeting is (todo #14), looked up alongside the checks below: its title
  // names the meeting, its guests are expected attendance. Never a Testmöte or a Privat space; best effort (null).
  const calendarP: Promise<MeetingCalendarEvent | null> =
    eventKind === "started" && org.calendar_id && !isPrivat(org)
      ? calendarSnapshotForStart({ userId: user.id, org, eventId: opts.calendarEventId ?? null })
      : Promise.resolve(null);

  // A video call (0097): the event's guest list suggests the call's other side when there is exactly
  // one other guest. A förening: only its chosen shared calendar. Privat and a Företag: the starter's
  // own calendar event (the confirmed one, else the one happening now), and only when it has a video
  // meeting link and covers this moment. Best effort; only a count and a person id are kept.
  const callEventId = opts.calendarEventId ?? null;
  const callAttendeesP =
    captureSource === "call" && eventKind === "started" && !opts.isTest
      ? attendeesForCall({
          ownCalendar: Boolean(privat) || company,
          orgEvent: calendarP,
          confirmed: foretag?.callEvent ?? null,
          readOwn: async () => (callEventId ? (await foretagEventById(user.id, callEventId))?.call : (await foretagEventNow(user.id))?.call),
          at: new Date(),
        })
      : Promise.resolve(null);

  // The template applies to the in-app document; a Privat recording stays Enkel.
  const format = privat ? { id: null, profile: STANDARD.enkel, ensureKind: null } : await resolveFormat(orgId, opts);
  if (!format) return failed("bad_format", 400, "Mötesformatet finns inte i organisationen. Ladda om sidan och försök igen.");

  const calendarEvent = await calendarP;
  const meetingId = randomUUID();
  const startedAt = new Date();
  const isTest = opts.isTest ?? eventKind === "test_started";
  const eventTitle = (company ? foretag?.eventTitle : calendarEvent?.title) || null;

  // A Privat recording is topic-led like Standard (APP_TOPICS_KEY): one heading per talking point,
  // "Att göra" at the end. Recordings started before this keep `{}` and stay flat (five sections).
  const setup: DocSetup = privat
    ? { sectionRanges: { [APP_TOPICS_KEY]: true }, title: privatTitle(privat.name, startedAt) }
    : prep
      ? preparedSetup(meetingTitle(org.name, startedAt, { test: isTest, eventTitle: eventTitle ?? prep.title }), prep)
      : appDocumentSetup(
        meetingTitle(org.name, startedAt, { test: isTest, eventTitle }),
        format.profile.kind === "enkel" ? format.profile : withGoalItems(format.profile, await goalTitles(orgId, opts.goalIds ?? [])),
      );
  const agendaRoles: Record<string, ItemRole> = setup.outline?.roles ?? {};
  const layout = setup.outline ? "format" : "v1";

  const row = {
    id: meetingId,
    org_id: orgId,
    started_by: user.id,
    doc_id: null,
    notes_tab_id: null,
    transcript_tab_id: null,
    header_range: null,
    header_rendered: null,
    section_ranges: setup.sectionRanges,
    status: "live",
    consent_confirmed_at: startedAt.toISOString(),
    started_at: startedAt.toISOString(),
    agenda_doc: false,
    layout,
    // A standard row for `formatKind` is ensured after the guard (no write for a refused start).
    format_profile_id: format.id,
    is_test: isTest,
    // Only on a Testmöte, and only when there is one to mark (a database before 0094 never sees it).
    ...(isTest && opts.testFixture === true ? { test_fixture: true } : {}),
    agenda_roles: agendaRoles,
    // A format meeting: its agenda items, the in-app document's headings.
    ...(setup.outline ? { agenda_outline: setup.outline.items } : {}),
    ...(opts.inviteAttendees === false ? { invite_attendees: false } : {}),
    ...(privat ? { context_id: privat.id } : {}),
    ...(foretag ? { group_id: foretag.groupId, private: foretag.private, context_id: foretag.customerId } : {}),
    ...(!foretag && customerId ? { context_id: customerId } : {}),
    // capture_source only when it isn't the default (0058).
    ...(captureSource === "call" ? { capture_source: captureSource } : {}),
  };
  const { error: insertError } = await supabaseAdmin().from("meetings").insert(row);
  if (insertError) {
    console.error(`meetings: insert failed: ${insertError.message}`);
    return failed("save_failed", 500, "Mötet kunde inte sparas. Försök igen om en liten stund.");
  }

  // Re-check after the insert, atomically (0027: per starter and per org): of concurrent starts
  // exactly one survives; the guard deletes a losing row itself.
  const guardArgs = { p_meeting_id: meetingId, p_max_per_hour: MAX_STARTS_PER_HOUR };
  let { data: guard, error: guardError } = await supabaseAdmin().rpc("guard_meeting_start_v2", guardArgs);
  // A database without 0027 yet (deploy order): the 0021 guard, so a start never fails on it.
  if (guardError && (guardError.code === "PGRST202" || guardError.code === "42883")) {
    console.warn("meetings: guard_meeting_start_v2 missing; using guard_meeting_start (0021)");
    ({ data: guard, error: guardError } = await supabaseAdmin().rpc("guard_meeting_start", guardArgs));
  }
  if (guardError) throw new Error(`meetings: start guard: ${guardError.message}`);
  if (guard === "starter_busy") return startBusy();
  if (guard === "start_rate") return startRate();
  if (guard === "org_busy") return failed("already_live", 409, "Ett möte pågår redan i organisationen. Avsluta det först.");
  if (guard !== "ok") throw new Error(`meetings: start guard: ${String(guard)}`);

  // Förbered möte (0096): claim the prep, once (one conditional update). Another start took it
  // first: this one is undone before anything else is written.
  if (prep && !(await claimPrep(prep.id, meetingId))) {
    await undoStart(meetingId);
    return failed("prep_gone", 409, "Den förberedda dagordningen finns inte längre. Ladda om sidan och starta igen.");
  }

  // The start stands. Only now the standard format row.
  const admin = supabaseAdmin();
  if (format.ensureKind) {
    try {
      const formatProfileId = await ensureStandardRow(orgId, format.ensureKind);
      const { error } = await admin.from("meetings").update({ format_profile_id: formatProfileId }).eq("id", meetingId);
      if (error) throw new Error(error.message);
    } catch (err) {
      // Never run a meeting under the wrong format (profileFor would read Enkel): undo the start.
      console.error(`meetings: format row failed: ${(err as Error).message}`);
      const { error } = await admin.from("meetings").delete().eq("id", meetingId);
      if (error) {
        // The row stays: never leave it live (it would block the org). Abandoned instead.
        console.error(`meetings ${meetingId}: undo after format row failure: ${error.message}`);
        const { error: e2 } = await admin
          .from("meetings")
          .update({ status: "abandoned", end_status: "abandoned", ended_at: new Date().toISOString() })
          .eq("id", meetingId);
        if (e2) console.error(`meetings ${meetingId}: marking abandoned failed: ${e2.message}`);
      }
      return failed("save_failed", 500, "Mötet kunde inte sparas. Försök igen om en liten stund.");
    }
  }

  if (calendarEvent) await saveCalendarEvent(meetingId, calendarEvent);
  if (foretag) await saveAttendees(meetingId, foretag.attendees);
  const callAttendees = await callAttendeesP;
  if (callAttendees) await saveCallGuests(meetingId, orgId, { id: user.id, email: user.email ?? null }, callAttendees);

  const log = (kind: MeetingEventKind, detail: Record<string, unknown>) =>
    logEvent(meetingId, kind, detail).catch((e: Error) => console.error(`meetings: logEvent: ${e.message}`));
  await log(eventKind, {
    by: user.id,
    layout,
    // Counts only: never the agenda's text.
    ...(prep ? { prepared: prep.items.length } : {}),
    // Counts only: never the event's title or guests.
    ...(calendarEvent ? { calendar: { expected: calendarEvent.expected.length, declined: calendarEvent.declined.length } } : {}),
  });

  let carried = 0;
  if (setup.outline) {
    try {
      carried = await prefill({
        meeting: { id: meetingId, org_id: orgId, agenda_roles: agendaRoles },
        starter: { id: user.id, db: supabase },
        profile: format.profile,
        isTest,
        fictional: isTest && opts.testFixture === true,
        startedAt,
        // The tree: only the same group's (or the whole förening's) earlier meetings, never into or out of a Privat möte.
        // A Företag: also the same customer only (or none), never across customers.
        scope: carryScope({
          tree: Boolean(foretag),
          company,
          groupId: foretag?.groupId ?? null,
          private: foretag?.private ?? false,
          customerId: foretag ? foretag.customerId : customerId,
        }),
        tree: hasTree(org),
        log,
      });
    } catch (err) {
      console.error(`meetings ${meetingId}: pre-fill failed: ${(err as Error).message}`);
    }
  }

  // Privat: the picker suggests this context next time.
  if (privat) {
    const { error } = await admin.from("contexts").update({ last_used_at: startedAt.toISOString() }).eq("id", privat.id);
    if (error) console.error(`meetings ${meetingId}: context last used: ${error.message}`);
  }

  return {
    ok: true,
    meetingId,
    docUrl: "",
    orgName: org.name,
    title: setup.title,
    shareFailed: 0,
    docPlace: "own_folder",
    missedMeetingFolder: false,
    agenda: false,
    appended: [],
    carried,
    warnings: [],
  };
}

/**
 * The matched calendar event on the meeting (0046), for the tick's header and the summary's
 * attendance. Best effort: a database without 0046, or any failure, only logs.
 */
async function saveCalendarEvent(meetingId: string, event: MeetingCalendarEvent): Promise<void> {
  const { guests, attendees: _attendees, ...stored } = event;
  const { error } = await supabaseAdmin().from("meetings").update({ calendar_event: stored }).eq("id", meetingId);
  if (error) console.warn(`meetings ${meetingId}: calendar event not saved (${error.code ?? ""}): ${error.message}`);
  // The guests outside the people list (0067): server only, never in the row members read.
  const rows = (guests ?? [])
    .filter((g) => g.email)
    .slice(0, 100)
    .map((g) => ({ meeting_id: meetingId, email: g.email!, name: g.name ? g.name.slice(0, 120) : null, response: g.response ? g.response.slice(0, 20) : null }));
  if (rows.length) {
    const { error: guestError } = await supabaseAdmin().from("meeting_calendar_guests").upsert(rows, { onConflict: "meeting_id,email", ignoreDuplicates: true });
    if (guestError) console.warn(`meetings ${meetingId}: calendar guests not saved (${guestError.code ?? ""}): ${guestError.message}`);
  }
}

// ---------------------------------------------------------------------------------------------
// Privat (0045)

/** The context a Privat start asked for, only when it is this space's. */
async function privatContext(orgId: string, contextId: unknown): Promise<{ id: string; name: string } | null> {
  if (typeof contextId !== "string" || !isUuid(contextId)) return null;
  const { data, error } = await supabaseAdmin().from("contexts").select("id, name").eq("id", contextId).eq("org_id", orgId).maybeSingle();
  if (error) throw new Error(`meetings: context: ${error.message}`);
  return (data as { id: string; name: string } | null) ?? null;
}

/**
 * An org meeting's document setup (no Doc). Standard (Enkel) is topic-led like a topic Doc
 * (lib/notes/topics.ts APP_TOPICS_KEY); any other template gets its agenda items as the outline
 * (the keys and roles a new Doc in it got before PR D).
 */
function appDocumentSetup(title: string, profile: FormatProfile): DocSetup {
  if (profile.kind === "enkel") return { sectionRanges: { [APP_TOPICS_KEY]: true }, title };
  const items = skeletonOutline(profile);
  return { sectionRanges: {}, title, outline: { items, roles: Object.fromEntries(items.map((i) => [i.key, i.role])) } };
}

/**
 * A meeting started from a prepared agenda (0096): its items in order are the outline (`ag-1` …,
 * the roles as prepared, "Från förra veckan" where it was put), whatever the template; the
 * template still gives the title, the tasks section and the numbering.
 */
export function preparedSetup(title: string, prep: Pick<MeetingPrep, "items">): DocSetup {
  const items = prepOutline(prep.items);
  return { sectionRanges: {}, title, outline: { items, roles: Object.fromEntries(items.map((i) => [i.key, i.role])) } };
}

/**
 * Claim the prep for this meeting, atomically: only while it is unused. False: another start (or
 * a failure) got there first; the caller undoes its start.
 */
async function claimPrep(prepId: string, meetingId: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin()
    .from("meeting_preps")
    .update({ used_at: new Date().toISOString(), used_meeting_id: meetingId })
    .eq("id", prepId)
    .is("used_at", null)
    .select("id");
  if (error) {
    console.error(`meetings ${meetingId}: prep claim: ${error.message}`);
    return false;
  }
  return (data ?? []).length === 1;
}

/** Take a start back after the guard (it never ran): delete the row, else mark it abandoned (never left live). */
async function undoStart(meetingId: string): Promise<void> {
  const admin = supabaseAdmin();
  const { error } = await admin.from("meetings").delete().eq("id", meetingId);
  if (!error) return;
  console.error(`meetings ${meetingId}: undo: ${error.message}`);
  const { error: e2 } = await admin.from("meetings").update({ status: "abandoned", end_status: "abandoned", ended_at: new Date().toISOString() }).eq("id", meetingId);
  if (e2) console.error(`meetings ${meetingId}: marking abandoned failed: ${e2.message}`);
}

// ---------------------------------------------------------------------------------------------
// Format

/**
 * The meeting's format, read only: `formatProfileId` (must be this org's, never a deleted
 * template's) → `formatKind` (the constant; its row is ensured only once every check has passed)
 * → the org default (Enkel when none). Null: the id is not a usable profile of this org.
 */
async function resolveFormat(
  orgId: string,
  opts: StartOptions,
): Promise<{ id: string | null; profile: FormatProfile; ensureKind: StandardKind | null } | null> {
  const db = supabaseAdmin();
  if (opts.formatProfileId) {
    // Explicitly this org's: RLS alone would let a member of two orgs use the other org's profile.
    const { data, error } = await db
      .from("format_profiles")
      .select("id, org_id, profile")
      .eq("id", opts.formatProfileId)
      .eq("org_id", orgId)
      .maybeSingle();
    if (error) throw new Error(`meetings: format: ${error.message}`);
    const profile = data && data.org_id === orgId ? parseProfile(data.profile) : null;
    if (!profile) return null;
    // A deleted template (0093) is never started with again (a stale `?mall=` or start screen).
    const { data: tpl, error: tplError } = await db.from("format_templates").select("deleted_at").eq("format_profile_id", opts.formatProfileId).maybeSingle();
    if (tplError) throw new Error(`meetings: template: ${tplError.message}`);
    if (tpl?.deleted_at) return null;
    return { id: data!.id as string, profile, ensureKind: null };
  }
  if (opts.formatKind) return { id: null, profile: STANDARD[opts.formatKind], ensureKind: opts.formatKind };
  const def = await orgDefaultFormat(db, orgId);
  return { id: def.id, profile: def.profile, ensureKind: null };
}

// ---------------------------------------------------------------------------------------------
// Från förra veckan

/**
 * Save the previous meeting's open tasks as fresh rows under the follow-up item (answer 3: at
 * start, before the first tick); the rows are the document. No tick lease exists yet, so plain
 * service-role writes, not save_note_rows. Returns the number of carried rows saved.
 */
async function prefill(input: {
  meeting: Pick<MeetingRow, "id" | "org_id" | "agenda_roles">;
  profile: FormatProfile;
  isTest: boolean;
  /** The fictional club's Testmöte: its people, never the org's (Ruling 38). */
  fictional?: boolean;
  startedAt: Date;
  /** The tree (0050, 0054): which earlier meetings may carry tasks in; "none" for a Privat möte. Null: every one (no tree). */
  scope?: CarryScope | "none";
  /** Who starts it: earlier meetings and protocols carry only what they may see themselves. */
  starter: { id: string; db: SupabaseClient };
  /** The org uses the tree (0054): which imported protocols every member reads (0082). Required: no permissive default. */
  tree: boolean;
  log: (kind: MeetingEventKind, detail: Record<string, unknown>) => Promise<unknown>;
}): Promise<number> {
  const { meeting, profile } = input;
  const db = supabaseAdmin();
  const groupBy = profile.tasksSection?.groupBy ?? "role";
  const followup = Object.entries(meeting.agenda_roles ?? {}).find(([, role]) => role === "followup")?.[0];
  const scope = input.scope ?? null;
  if (!followup || scope === "none") return 0;

  // Testmöten pull only from Testmöten, real meetings only from real ones (answer 7).
  const fictional = input.isTest && input.fictional === true;
  const prevFound = await previousMeeting(meeting.org_id, input.isTest, input.startedAt, db, false, scope ?? undefined, input.isTest ? fictional : undefined);
  // Only a meeting the starter may see themselves (the same check as Förbered möte's preview).
  const prevMeeting = prevFound && (await userSeesMeeting(input.starter.id, prevFound.id, db)) ? prevFound : null;
  // An imported protocol newer than that meeting (or no meeting at all): its open tasks, as
  // Förbered möte carries them. Real meetings for the whole org only (the protocols are the whole
  // org's), and only protocols every member reads (0082). Never into a customer's meeting.
  let imported: { id: string; rows: NoteItemRow[] } | null = null;
  if (!input.isTest && carriesImports(scope)) {
    const startDate = localDate(input.startedAt);
    const protocol = await latestSharedProtocol(db, meeting.org_id, startDate, input.tree);
    const src = startImportSource({
      prepared: null,
      prev: prevMeeting ? { id: prevMeeting.id, date: prevMeeting.startedAt ? localDate(new Date(prevMeeting.startedAt)) : "0000-00-00" } : null,
      protocol,
      startDate,
    });
    const items = src && (await userReadsProtocol(input.starter.db, src.id)) ? await protocolTasks(db, meeting.org_id, src.id) : null;
    if (src && items) imported = { id: src.id, rows: importedOpenRows(src.id, items) };
  }
  const prev = imported ?? prevMeeting;
  if (!prev) return 0;

  const [prevRows, ppl] = await Promise.all([
    imported
      ? Promise.resolve(imported.rows)
      : db
          .from("note_items")
          .select("*")
          .eq("meeting_id", prev.id)
          .then(({ data, error }) => {
            if (error) throw new Error(`prefill: previous rows: ${error.message}`);
            return (data ?? []) as NoteItemRow[];
          }),
    // The fixture's people (no rows read or referenced) for the fictional club's Testmöte.
    fictional ? Promise.resolve({ data: testPeople(meeting.org_id), error: null }) : db.from("people").select("id, name, role").eq("org_id", meeting.org_id),
  ]);
  if (ppl.error) throw new Error(`prefill: people: ${ppl.error.message}`);
  const carried = carriedForMeeting({
    meetingId: meeting.id,
    prev: { id: prev.id, rows: prevRows },
    sameDoc: null,
    intact: () => false,
    followup,
    people: (ppl.data ?? []) as RolePerson[],
    groupBy,
    fictional,
  });
  if (!carried.length) return 0;
  const { error: insertError } = await db.from("note_items").insert(carried);
  if (insertError) throw new Error(`prefill: insert: ${insertError.message}`);
  await input.log("followup_prefilled", { count: carried.length, adopted: 0, rendered: true, from: imported ? "import" : "meeting" });
  return carried.length;
}

// ---------------------------------------------------------------------------------------------
// Limits

const startBusy = () =>
  failed("starter_busy", 409, "Du har redan ett möte igång. Öppna det och avsluta det först (under Möten i organisationen).");
const startRate = () =>
  failed("start_rate", 429, "Du har startat många möten den senaste timmen. Vänta en stund och försök igen.");

/**
 * Per-user start limits (Ruling 39), counted from meetings rows across every org: at most one
 * live meeting per starter, and MAX_STARTS_PER_HOUR starts per rolling hour. Checked before the
 * meeting row is written; guard_meeting_start_v2 (0027) enforces the same atomically after the insert.
 */
async function startLimit(userId: string): Promise<StartResult | null> {
  const db = supabaseAdmin();
  const hourAgo = new Date(Date.now() - 3600_000).toISOString();
  const [active, recent] = await Promise.all([
    db.from("meetings").select("id, started_at").eq("started_by", userId).eq("status", "live"),
    db.from("meetings").select("id, started_at").eq("started_by", userId).gte("started_at", hourAgo),
  ]);
  if (active.error) throw new Error(`meetings: start limit: ${active.error.message}`);
  if (recent.error) throw new Error(`meetings: start limit: ${recent.error.message}`);
  if ((active.data ?? []).length > 0) return startBusy();
  if ((recent.data ?? []).length >= MAX_STARTS_PER_HOUR) return startRate();
  return null;
}
