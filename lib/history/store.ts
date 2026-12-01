import type { SupabaseClient } from "@supabase/supabase-js";
import { hasTree } from "@/lib/foretag/tree";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { defaultAudience, historyTier, parseAudience, viewerFilter, type GoalTier, type ImportAudience, type Viewer } from "./audience";
import type { HistoryItem, HistoryKind, HistoryMeeting } from "./types";

// Imported protocols (0032) read with the caller's client (RLS: each batch's audience, 0082) and
// written through save_history_protocol (admins only). Items are read in pages past PostgREST's cap.

const PAGE = 1000;

export interface HistorySummary {
  count: number;
  first: string | null;
  last: string | null;
}

export async function historySummary(db: SupabaseClient, orgId: string): Promise<HistorySummary> {
  const { data, error } = await db.from("history_protocols").select("meeting_date").eq("org_id", orgId).order("meeting_date");
  if (error) throw new Error(`history: protocols: ${error.message}`);
  const dates = ((data ?? []) as { meeting_date: string }[]).map((r) => r.meeting_date);
  return { count: dates.length, first: dates[0] ?? null, last: dates.at(-1) ?? null };
}

interface ItemRow {
  protocol_id: string;
  position: number;
  kind: HistoryKind;
  text: string;
  topic: string | null;
  owner: string | null;
  done: boolean | null;
}

/** Does the org use the tree (a Företag, or a förening with groups)? */
export async function orgTree(db: SupabaseClient, orgId: string): Promise<boolean> {
  const { data, error } = await db.from("orgs").select("*").eq("id", orgId).maybeSingle();
  if (error) throw new Error(`history: org: ${error.message}`);
  return hasTree(data as { kind?: string; groups_enabled?: boolean } | null);
}

/**
 * The viewer `userId` is in the org (role read with the service role), or null when not a member.
 * For paths whose client is not the user's own (the import cron, MCP, the meeting start).
 */
export async function viewerIn(orgId: string, userId: string | null | undefined): Promise<Viewer | null> {
  if (!userId) return null;
  const { data, error } = await supabaseAdmin().from("org_members").select("role").eq("org_id", orgId).eq("user_id", userId).maybeSingle();
  if (error) throw new Error(`history: role: ${error.message}`);
  return data ? { userId, isAdmin: (data as { role: string }).role === "admin" } : null;
}

/** The audience a new import is saved with: the admin's valid pick, else the default for the org. */
export async function importAudience(db: SupabaseClient, orgId: string, raw: unknown): Promise<{ ok: true; audience: ImportAudience } | { ok: false }> {
  if (raw === undefined || raw === null) return { ok: true, audience: defaultAudience(await orgTree(db, orgId)) };
  const audience = parseAudience(raw);
  return audience ? { ok: true, audience } : { ok: false };
}

/**
 * Every imported protocol of the org `viewer` reads (0082: each batch's audience, filtered here,
 * so it is the same with the user's client and the service role), as history meetings, oldest
 * first, and the tier of anything made from them (lib/history/audience.ts).
 */
export async function loadImportedHistory(db: SupabaseClient, orgId: string, viewer: Viewer): Promise<{ meetings: HistoryMeeting[]; tier: GoalTier }> {
  const tree = await orgTree(db, orgId);
  const { data, error } = await db
    .from("history_protocols")
    .select("id, meeting_date, audience")
    .eq("org_id", orgId)
    .or(viewerFilter(viewer, tree))
    .order("meeting_date");
  if (error) throw new Error(`history: protocols: ${error.message}`);
  const protocols = (data ?? []) as { id: string; meeting_date: string; audience: string | null }[];
  if (!protocols.length) return { meetings: [], tier: "alla" };
  const visible = new Set(protocols.map((p) => p.id));
  const rows: ItemRow[] = [];
  for (let from = 0; ; from += PAGE) {
    const res = await db
      .from("history_items")
      .select("protocol_id, position, kind, text, topic, owner, done")
      .eq("org_id", orgId)
      .order("protocol_id")
      .order("position")
      .range(from, from + PAGE - 1);
    if (res.error) throw new Error(`history: items: ${res.error.message}`);
    const page = (res.data ?? []) as ItemRow[];
    rows.push(...page.filter((r) => visible.has(r.protocol_id)));
    if (page.length < PAGE) break;
  }
  const byProtocol = new Map<string, HistoryItem[]>();
  for (const r of rows) {
    const list = byProtocol.get(r.protocol_id) ?? [];
    list.push({ kind: r.kind, text: r.text, topic: r.topic, owner: r.owner, done: r.done });
    byProtocol.set(r.protocol_id, list);
  }
  return {
    meetings: protocols.map((p) => ({ date: p.meeting_date, source: "import" as const, items: byProtocol.get(p.id) ?? [] })),
    tier: historyTier(protocols, viewer, tree),
  };
}

export async function saveImportedProtocol(
  db: SupabaseClient,
  input: { orgId: string; driveFileId: string; section: number; sections: number; date: string; dateFrom: "doc" | "file"; items: HistoryItem[]; audience?: ImportAudience | null },
): Promise<{ ok: true; id: string } | { ok: false; code: string | null; message: string }> {
  // null: a job from before 0082 (no audience on it) saves as before, under the legacy rule.
  const { data, error } = await db.rpc("save_history_protocol", {
    ...(input.audience ? { p_audience: input.audience } : {}),
    p_org_id: input.orgId,
    p_drive_file_id: input.driveFileId,
    p_section: input.section,
    p_sections: input.sections,
    p_meeting_date: input.date,
    p_date_from: input.dateFrom,
    p_items: input.items,
  });
  return error ? { ok: false, code: error.code ?? null, message: error.message } : { ok: true, id: data as string };
}

/** An admin's correction of a protocol's date (one that came from the file's creation date). */
export async function setProtocolDate(db: SupabaseClient, orgId: string, protocolId: string, date: string): Promise<{ ok: boolean; code: string | null }> {
  const { data, error } = await db.rpc("set_history_protocol_date", { p_org_id: orgId, p_protocol_id: protocolId, p_date: date });
  if (error) return { ok: false, code: error.code ?? null };
  return { ok: data === true, code: null };
}

/** Tab ids of the transcript tabs Simon Says wrote for the org's meetings: never read by an import. */
export async function transcriptTabIds(db: SupabaseClient, orgId: string): Promise<Set<string>> {
  const { data, error } = await db.from("meetings").select("transcript_tab_id").eq("org_id", orgId).not("transcript_tab_id", "is", null);
  if (error) throw new Error(`history: transcript tabs: ${error.message}`);
  return new Set(((data ?? []) as { transcript_tab_id: string }[]).map((r) => r.transcript_tab_id));
}

/** Drive ids of the org's own Simon Says Docs (their meetings are already in the history). */
export async function ownDocIds(db: SupabaseClient, orgId: string, docIds: string[]): Promise<Set<string>> {
  if (!docIds.length) return new Set();
  const { data, error } = await db.from("meetings").select("doc_id").eq("org_id", orgId).in("doc_id", docIds);
  if (error) throw new Error(`history: own docs: ${error.message}`);
  return new Set(((data ?? []) as { doc_id: string }[]).map((r) => r.doc_id));
}

/** The subject the extraction read (0083). Best effort: a failure leaves the protocol without one. */
export async function setProtocolSubject(db: SupabaseClient, orgId: string, protocolId: string, subject: string | null): Promise<void> {
  if (!subject) return;
  const { error } = await db.rpc("set_history_protocol_subject", { p_org_id: orgId, p_protocol_id: protocolId, p_subject: subject });
  if (error) console.error(`history: subject: ${error.code ?? error.message}`.slice(0, 200));
}
