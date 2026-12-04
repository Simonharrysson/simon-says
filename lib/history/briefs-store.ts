import "server-only";
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadOverviewInput } from "@/lib/dashboard/load";
import { stockholmDay } from "@/lib/home/tasks";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { historyTier, viewerFilter, type Reader } from "./audience";
import { applyDoneMarks, BRIEF_MAX_AGE_DAYS, BRIEF_VERSION, briefBasisInput, briefHistory, currentBasis, ownBriefHistory, type BriefTier, type DoneMark } from "./briefs-input";
import { readerImports, type ProtocolRow } from "./reader-imports";
import { orgTree } from "./store";
import type { Brief, HistoryItem, HistoryKind, HistoryMeeting } from "./types";

// Briefs (0083) are stored per audience TIER, like imported notes (0082 "Vem ska se det här?"):
// - "alla": built only from what every member reads;
// - "admins": also what admins read (imports for admins; legacy imports while the tree is on);
// - "user:<id>": also that user's own "Bara jag" imports.
// The viewer gets the most specific tier they are entitled to: the history is read with THEIR
// client and 0082's reader filter, and the tier follows from what turned up in it (historyTier).
// The row is written with the service role, so nobody can write briefs others read.

const PAGE = 1000;

export interface BriefHistory {
  history: HistoryMeeting[];
  basis: string;
  tier: BriefTier;
  /** The tier's "Gjort ✓" marks (0086), already applied to `history`. */
  marks: DoneMark[];
}

/** The tier's "Gjort ✓" marks (0086), as the viewer may read them (RLS: the brief tiers' rules). Never throws. */
export async function loadDoneMarks(db: SupabaseClient, orgId: string, tier: BriefTier): Promise<DoneMark[]> {
  const { data, error } = await db.from("customer_done").select("source_id, item, done_at").eq("org_id", orgId).eq("tier", tier).limit(2000);
  if (error) {
    // Before 0086 is applied the table is missing: no marks.
    if (!/customer_done/.test(error.message)) console.error(`briefs: marks: ${error.code ?? error.message}`.slice(0, 200));
    return [];
  }
  return ((data ?? []) as { source_id: string; item: string; done_at: string }[]).map((r) => ({ sourceId: r.source_id, item: r.item, day: stockholmDay(new Date(r.done_at)) }));
}

/** Imported notes and own meetings as the viewer may read them, the tier, and a fingerprint. */
export async function loadBriefHistory(db: SupabaseClient, orgId: string, userId: string, isAdmin: boolean, now = new Date()): Promise<BriefHistory> {
  const tree = await orgTree(db, orgId);
  // Admins read as themselves (Alla + Admins + their own "Bara jag"); anyone else gets the shared
  // "alla" tier only (0082's null reader: imports every member reads). A former admin's own
  // "Bara jag" imports never reach a brief they could not keep reading.
  const reader: Reader = isAdmin ? { userId, isAdmin: true } : null;
  const [input, imports] = await Promise.all([
    loadOverviewInput(db, orgId),
    readerImports(db, orgId, reader, tree).catch((err: Error) => {
      console.error(`briefs: imported: ${err.message}`.slice(0, 200));
      return { meetings: [] as HistoryMeeting[], rows: [] as ProtocolRow[] };
    }),
  ]);
  const contextIds = [...new Set(input.meetings.map((m) => m.context_id).filter((c): c is string => Boolean(c)))];
  const contexts = new Map<string, string>();
  if (contextIds.length) {
    const { data, error } = await db.from("contexts").select("id, name").in("id", contextIds.slice(0, 500));
    if (error) console.error(`briefs: contexts: ${error.message}`.slice(0, 200));
    for (const c of (data ?? []) as { id: string; name: string }[]) contexts.set(c.id, c.name);
  }
  const read = briefHistory(imports.meetings, ownBriefHistory(orgId, input, contexts, now));
  const kept = new Set(read.map((m) => m.id));
  // Only imports that made it into the history decide the tier (0082's historyTier).
  const tier = historyTier(imports.rows.filter((r) => kept.has(r.id)), reader, tree);
  // "Gjort ✓" (0086): the next build reads it, but it never makes the briefs stale on its own
  // (that would hold back every dated line until a rebuild); visibleBriefs hides the line at once.
  const marks = await loadDoneMarks(db, orgId, tier);
  const history = applyDoneMarks(read, marks);
  const basis = `${BRIEF_VERSION}:${createHash("sha256").update(briefBasisInput(read, tier)).digest("hex").slice(0, 32)}`;
  return { history, basis, tier, marks };
}

export interface StoredBriefs {
  briefs: Brief[];
  basis: string;
  generatedAt: string;
}

/** The stored briefs of one tier, as the viewer may read them (RLS), or null. */
export async function loadStoredBriefs(db: SupabaseClient, orgId: string, tier: BriefTier): Promise<StoredBriefs | null> {
  const { data, error } = await db.from("history_briefs").select("briefs, basis, generated_at").eq("org_id", orgId).eq("tier", tier).maybeSingle();
  if (error) {
    console.error(`briefs: stored: ${error.message}`.slice(0, 200));
    return null;
  }
  if (!data) return null;
  const row = data as { briefs: Brief[]; basis: string; generated_at: string };
  // Briefs from before 0086 could state inferred statuses ("Försenat"): never shown, rebuilt.
  if (!currentBasis(row.basis)) return { briefs: [], basis: row.basis, generatedAt: row.generated_at };
  return { briefs: Array.isArray(row.briefs) ? row.briefs : [], basis: row.basis, generatedAt: row.generated_at };
}

/** Out of date: built from another history, or older than BRIEF_MAX_AGE_DAYS. */
export function briefsStale(stored: StoredBriefs | null, basis: string, now = new Date()): boolean {
  if (!stored) return true;
  if (stored.basis !== basis) return true;
  return now.getTime() - Date.parse(stored.generatedAt) > BRIEF_MAX_AGE_DAYS * 86_400_000;
}

/** Stores one tier's briefs (service role: the caller checked the viewer is entitled to the tier). */
export async function saveBriefs(orgId: string, tier: BriefTier, basis: string, briefs: Brief[], db: SupabaseClient = supabaseAdmin()): Promise<boolean> {
  const { error } = await db.from("history_briefs").upsert({ org_id: orgId, tier, basis, briefs, generated_at: new Date().toISOString() }, { onConflict: "org_id,tier" });
  if (error) console.error(`briefs: save: ${error.code ?? error.message}`.slice(0, 200));
  return !error;
}
