import "server-only";
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadOverviewInput } from "@/lib/dashboard/load";
import { accountPersonName } from "@/lib/db/orgs";
import { stockholmDay } from "@/lib/home/tasks";
import { BRIEF_MAX_AGE_DAYS, briefBasisInput, briefHistory, ownBriefHistory } from "./briefs-input";
import { loadImportedHistory } from "./store";
import type { Brief, HistoryMeeting } from "./types";

// The viewer's briefs (0082): the history read with the VIEWER's client (RLS, the tree and
// Företag customer rules apply), the stored row (theirs only), and whether it is out of date.

export interface BriefHistory {
  history: HistoryMeeting[];
  basis: string;
}

/** Imported notes and own meetings as the viewer may read them, with a fingerprint. */
export async function loadBriefHistory(db: SupabaseClient, orgId: string, viewer: string, now = new Date()): Promise<BriefHistory> {
  const [input, imported] = await Promise.all([
    loadOverviewInput(db, orgId),
    loadImportedHistory(db, orgId).catch((err: Error) => {
      console.error(`briefs: imported: ${err.message}`.slice(0, 200));
      return [] as HistoryMeeting[];
    }),
  ]);
  const contextIds = [...new Set(input.meetings.map((m) => m.context_id).filter((c): c is string => Boolean(c)))];
  const contexts = new Map<string, string>();
  if (contextIds.length) {
    const { data, error } = await db.from("contexts").select("id, name").in("id", contextIds.slice(0, 500));
    if (error) console.error(`briefs: contexts: ${error.message}`.slice(0, 200));
    for (const c of (data ?? []) as { id: string; name: string }[]) contexts.set(c.id, c.name);
  }
  const history = briefHistory(imported, ownBriefHistory(orgId, input, contexts, now));
  const basis = createHash("sha256").update(briefBasisInput(history, viewer)).digest("hex").slice(0, 32);
  return { history, basis };
}

export interface StoredBriefs {
  briefs: Brief[];
  basis: string;
  generatedAt: string;
}

/** The viewer's own stored briefs, or null (none yet, or 0082 not applied). */
export async function loadStoredBriefs(db: SupabaseClient, orgId: string, userId: string): Promise<StoredBriefs | null> {
  const { data, error } = await db.from("history_briefs").select("briefs, basis, generated_at").eq("org_id", orgId).eq("user_id", userId).maybeSingle();
  if (error) {
    console.error(`briefs: stored: ${error.message}`.slice(0, 200));
    return null;
  }
  if (!data) return null;
  const row = data as { briefs: Brief[]; basis: string; generated_at: string };
  return { briefs: Array.isArray(row.briefs) ? row.briefs : [], basis: row.basis, generatedAt: row.generated_at };
}

/** Out of date: built from another history, or older than BRIEF_MAX_AGE_DAYS (rhythms go overdue). */
export function briefsStale(stored: StoredBriefs | null, basis: string, now = new Date()): boolean {
  if (!stored) return true;
  if (stored.basis !== basis) return true;
  return now.getTime() - Date.parse(stored.generatedAt) > BRIEF_MAX_AGE_DAYS * 86_400_000;
}

export async function saveBriefs(db: SupabaseClient, orgId: string, basis: string, briefs: Brief[]): Promise<boolean> {
  const { error } = await db.rpc("save_history_briefs", { p_org_id: orgId, p_basis: basis, p_briefs: briefs });
  if (error) console.error(`briefs: save: ${error.code ?? error.message}`.slice(0, 200));
  return !error;
}

export const todayStockholm = (now = new Date()) => stockholmDay(now);

/** The viewer's name as the notes would write it: their person on the org's list, else their account name. */
export async function viewerName(db: SupabaseClient, orgId: string, user: { id: string; email?: string | null; user_metadata?: Record<string, unknown> }): Promise<string> {
  const { data } = await db.from("people").select("name").eq("org_id", orgId).eq("member_user_id", user.id).limit(1).maybeSingle();
  const name = (data as { name?: string } | null)?.name?.trim();
  return name || accountPersonName(user);
}
