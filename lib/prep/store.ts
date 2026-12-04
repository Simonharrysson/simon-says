import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { carriesImports, carryScope } from "@/lib/agenda/carry-scope";
import { carriedItems, openTasks, previousMeeting, userReadsProtocol, userSeesMeeting } from "@/lib/agenda/followup";
import { localDate } from "@/lib/docs/create";
import type { NoteItemRow } from "@/lib/db/types";
import type { FormatProfile } from "@/lib/formats/schema";
import { ownerLabel, resolveOwner, type RolePerson } from "@/lib/people/roles";
import { followupSource, importedCarried } from "@/lib/prepare/carry-source";
import { goalLabel } from "@/lib/prepare/goals";
import { goalSuggestionsFor } from "@/lib/prepare/goals-load";
import { latestSharedProtocol, protocolTasks } from "@/lib/prepare/protocol-source";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { PREP_COLUMNS, readItems, type CarriedLine, type CarryOrigin, type MeetingPrep, type PrepItem } from "./model";

export type { CarriedLine, CarryOrigin };

// meeting_preps (0096), server side. Every read and write goes through the CALLER's client, so
// RLS decides who sees and who writes (the start's rule, the meetings' visibility). A database
// without 0096 (deploy order) reads as "nothing prepared", never as an error. The förening's text
// is never logged: ids and counts only.

/** A table this database doesn't have yet (code deployed before 0096). */
const missingTable = (code: string | undefined) => code === "42P01" || code === "PGRST205";

const asPrep = (row: Record<string, unknown>): MeetingPrep => ({ ...(row as unknown as MeetingPrep), items: readItems(row.items) });

/** Upcoming preps the caller can see (today and later, not used), soonest first. */
export async function upcomingPreps(db: SupabaseClient, orgId: string, today: string): Promise<MeetingPrep[]> {
  const { data, error } = await db
    .from("meeting_preps")
    .select(PREP_COLUMNS)
    .eq("org_id", orgId)
    .gte("meeting_date", today)
    .is("used_at", null)
    .order("meeting_date", { ascending: true })
    .order("meeting_time", { ascending: true, nullsFirst: true })
    .limit(20);
  if (error) {
    if (!missingTable(error.code)) console.error(`meeting_preps: upcoming: ${error.message}`);
    return [];
  }
  return ((data ?? []) as Record<string, unknown>[]).map(asPrep);
}

/** The caller's visible preps of one day (the start screen's lookup). */
export async function prepsOn(db: SupabaseClient, orgId: string, date: string): Promise<MeetingPrep[]> {
  const { data, error } = await db.from("meeting_preps").select(PREP_COLUMNS).eq("org_id", orgId).eq("meeting_date", date).is("used_at", null).limit(20);
  if (error) {
    if (!missingTable(error.code)) console.error(`meeting_preps: by date: ${error.message}`);
    return [];
  }
  return ((data ?? []) as Record<string, unknown>[]).map(asPrep);
}

/** One prep by id, as the caller sees it (RLS), or null. */
export async function prepById(db: SupabaseClient, orgId: string, id: string): Promise<MeetingPrep | null> {
  const { data, error } = await db.from("meeting_preps").select(PREP_COLUMNS).eq("id", id).eq("org_id", orgId).maybeSingle();
  if (error) {
    if (!missingTable(error.code)) console.error(`meeting_preps: by id: ${error.message}`);
    return null;
  }
  return data ? asPrep(data as Record<string, unknown>) : null;
}

/** The open shared prep of a slot (the whole org's: no group, not a Privat möte; not used yet), as the caller sees it. */
export async function sharedPrep(db: SupabaseClient, orgId: string, slot: string): Promise<MeetingPrep | null> {
  const { data, error } = await db
    .from("meeting_preps")
    .select(PREP_COLUMNS)
    .eq("org_id", orgId)
    .eq("slot", slot)
    .is("group_id", null)
    .eq("private", false)
    .is("used_at", null)
    .maybeSingle();
  if (error) {
    if (!missingTable(error.code)) console.error(`meeting_preps: by slot: ${error.message}`);
    return null;
  }
  return data ? asPrep(data as Record<string, unknown>) : null;
}

export type SavePrepResult =
  | { ok: true; prep: MeetingPrep }
  | { ok: false; error: "forbidden" | "used" | "missing" | "failed" | "hidden" };

/**
 * Save the shared prep of a slot (autosave): update the row when it exists, else insert it. The
 * caller's client: RLS refuses anyone who may not start a meeting here (forbidden) and a prep a
 * meeting already started from (used).
 */
export async function savePrep(
  db: SupabaseClient,
  orgId: string,
  slot: string,
  input: {
    items: PrepItem[];
    /** Changed on every save (a date slot's time). */
    time?: string | null;
    /** Only when the row is made (a calendar event's day, time and title are read once, then kept). */
    created: () => Promise<{ date: string; time: string | null; title: string | null } | null>;
  },
): Promise<SavePrepResult | { ok: false; error: "gone" }> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const existing = await sharedPrep(db, orgId, slot);
    if (existing) {
      if (existing.used_at) return { ok: false, error: "used" };
      const values = { items: input.items, ...(input.time !== undefined ? { meeting_time: input.time } : {}) };
      const { data, error } = await db.from("meeting_preps").update(values).eq("id", existing.id).is("used_at", null).select(PREP_COLUMNS);
      if (error) return failure(error);
      const row = (data ?? [])[0] as Record<string, unknown> | undefined;
      if (row) return { ok: true, prep: asPrep(row) };
      // Seen but not written: a meeting started from it just now, or RLS (may not start here).
      const now = await prepById(db, orgId, existing.id);
      return { ok: false, error: now?.used_at ? "used" : "forbidden" };
    }
    const at = await input.created();
    if (!at) return { ok: false, error: "gone" };
    const isEvent = slot.startsWith("event:");
    // A person writes the items (and a date's time); a date's day comes from its slot (the trigger).
    const { data, error } = await db
      .from("meeting_preps")
      .insert({ org_id: orgId, slot, items: input.items, ...(isEvent ? {} : { meeting_time: input.time !== undefined ? input.time : at.time }) })
      .select(PREP_COLUMNS)
      .single();
    if (error?.code === "23505") {
      // Someone else made it just now: update theirs. Still there and still unseen: it is an
      // agenda this caller may not see (a meeting they can't see), never a retry loop.
      if (attempt === 0) continue;
      return { ok: false, error: "hidden" };
    }
    if (error) return failure(error);
    const row = data as Record<string, unknown>;
    if (!isEvent) return { ok: true, prep: asPrep(row) };
    // A calendar event's day, time and title are the server's, read from the calendar (never the
    // request): written with the service role, right after the caller's own insert passed RLS.
    const { data: dated, error: dateError } = await supabaseAdmin()
      .from("meeting_preps")
      .update({ meeting_date: at.date, meeting_time: at.time, title: at.title })
      .eq("id", row.id as string)
      .select(PREP_COLUMNS)
      .single();
    if (dateError) {
      console.error(`meeting_preps: event day: ${dateError.message}`);
      await supabaseAdmin().from("meeting_preps").delete().eq("id", row.id as string);
      return { ok: false, error: "failed" };
    }
    return { ok: true, prep: asPrep(dated as Record<string, unknown>) };
  }
  return { ok: false, error: "hidden" };
}

function failure(error: { code?: string; message: string }): SavePrepResult {
  if (missingTable(error.code)) return { ok: false, error: "missing" };
  // RLS refused the row (with check), or a column grant.
  if (error.code === "42501") return { ok: false, error: "forbidden" };
  console.error(`meeting_preps: save: ${error.message}`);
  return { ok: false, error: "failed" };
}

// ---------------------------------------------------------------------------------------------
// Från förra veckan, read live (never stored in the prep)


/**
 * The open tasks the meeting will carry under "Från förra veckan", by the start's own rule
 * (lib/agenda/carry-scope.ts, as lib/meetings/start.ts prefill): the last real meeting in the
 * meeting's scope (its group, or the whole org's; a Företag's without a customer), or an imported
 * protocol every member reads that is newer (a whole-org meeting only). The prep's meeting is the
 * whole org's until a group is chosen at the start; the editor says so. Text and owner only:
 * never a status Simon Says can't know. Service role, after the caller's membership check; only
 * meetings in that scope, never a Privat möte, so nothing the prep's readers can't see.
 */
export async function carriedPreview(
  orgId: string,
  date: string,
  opts: { tree: boolean; company: boolean; groupId: string | null; private: boolean; profile: FormatProfile; now?: Date; viewer: { id: string; db: SupabaseClient } },
): Promise<{ origin: CarryOrigin; lines: CarriedLine[] }> {
  try {
    const db = supabaseAdmin();
    const now = opts.now ?? new Date();
    const groupBy = opts.profile.tasksSection?.groupBy ?? "role";
    const scope = carryScope({ tree: opts.tree, company: opts.company, groupId: opts.groupId, private: opts.private, customerId: null });
    if (scope === "none") return { origin: { kind: "none" }, lines: [] };
    const [found, shared, ppl] = await Promise.all([
      previousMeeting(orgId, false, now, db, false, scope ?? undefined),
      carriesImports(scope) ? latestSharedProtocol(db, orgId, date, opts.tree) : Promise.resolve(null),
      db.from("people").select("id, name, role").eq("org_id", orgId),
    ]);
    if (ppl.error) throw new Error(ppl.error.message);
    // Only what the viewer may see themselves (the start checks the starter the same way): the
    // meeting by the meetings rule, the protocol by its audience (their own client, RLS).
    const [prev, protocol] = await Promise.all([
      found && (await userSeesMeeting(opts.viewer.id, found.id, db)) ? found : null,
      shared && (await userReadsProtocol(opts.viewer.db, shared.id)) ? shared : null,
    ]);
    const people = (ppl.data ?? []) as RolePerson[];
    const pick = followupSource({
      prev: prev ? { id: prev.id, date: prev.startedAt ? localDate(new Date(prev.startedAt)) : "0000-00-00" } : null,
      protocol,
      preparedDate: date,
    });
    let rows: NoteItemRow[] = [];
    if (pick.use === "meeting" && prev) {
      const { data, error } = await db.from("note_items").select("*").eq("meeting_id", prev.id);
      if (error) throw new Error(error.message);
      rows = carriedItems(prev.id, openTasks((data ?? []) as NoteItemRow[]), "followup", people, groupBy);
    } else if (pick.use === "import" && protocol) {
      const items = await protocolTasks(db, orgId, protocol.id);
      if (items) rows = importedCarried(protocol.id, items, "followup", people, groupBy);
    }
    return {
      origin: pick.origin,
      lines: rows.map((r) => ({
        id: r.id,
        text: r.text,
        owner: r.owner ? ownerLabel(resolveOwner(r.owner, people), r.owner, groupBy) || null : null,
      })),
    };
  } catch (err) {
    console.error(`meeting_preps: carried preview: ${(err as Error).message}`);
    return { origin: { kind: "none" }, lines: [] };
  }
}

/** "Mål att ta upp": the whole org's goals worth a moment (the agenda is shared, 0082). Never fails. */
export async function prepGoals(db: SupabaseClient, orgId: string): Promise<{ id: string; label: string; reason: string }[]> {
  const goals = await goalSuggestionsFor(db, orgId, null);
  return goals.map((g) => ({ id: g.goalId, label: goalLabel(g.title), reason: g.reason }));
}
