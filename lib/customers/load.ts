import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { currentBasis, subjectDetail, visibleBriefs, type DoneMark, type SubjectDetail } from "@/lib/history/briefs-input";
import { briefsStale, loadBriefHistory, loadStoredBriefs } from "@/lib/history/briefs-store";
import type { Brief, HistoryMeeting } from "@/lib/history/types";
import { customerCards, type CustomerCard, type CustomerRecord } from "./cards";

// What Kunder (and Översikt in an org without Kunder) shows (0085), read as the viewer: their own
// briefs (the most specific tier they are entitled to, 0083) and the customers they may read (RLS
// on contexts), merged into one card per customer. Never throws: a failed part is left out.

export interface CustomerRow extends CustomerRecord {
  logo_tried_at: string | null;
}

/** The customers the viewer may read (RLS), with their site and icon (0085; before it: name and domain only). */
export async function readCustomers(db: SupabaseClient, orgId: string): Promise<CustomerRow[]> {
  const full = await db.from("contexts").select("id, name, domain, website, logo_at, logo_tried_at").eq("org_id", orgId).order("name").limit(1000);
  if (!full.error) return (full.data ?? []) as CustomerRow[];
  const old = await db.from("contexts").select("id, name, domain").eq("org_id", orgId).not("domain", "is", null).order("name");
  if (old.error) throw new Error(`customers: ${old.error.message}`);
  return ((old.data ?? []) as { id: string; name: string; domain: string }[]).map((c) => ({ ...c, website: c.domain, logo_at: null, logo_tried_at: null }));
}

export interface ViewerBriefs {
  briefs: Brief[];
  details: SubjectDetail[];
  history: HistoryMeeting[];
  marks: DoneMark[];
  stale: boolean;
  generatedAt: string | null;
}

/** The viewer's briefs (0083), with what the viewer reads now and their "Gjort ✓" applied. */
export async function viewerBriefs(db: SupabaseClient, orgId: string, userId: string, isAdmin: boolean): Promise<ViewerBriefs> {
  const loaded = await loadBriefHistory(db, orgId, userId, isAdmin);
  const stored = await loadStoredBriefs(db, orgId, loaded.tier);
  const briefs = visibleBriefs(stored?.briefs ?? [], loaded.history, loaded.marks);
  return {
    briefs,
    details: briefs.map((b) => subjectDetail(b, loaded.history)),
    history: loaded.history,
    marks: loaded.marks,
    // Nothing to read yet: nothing to build (no "reading" state for an empty history).
    stale: loaded.history.length > 0 && briefsStale(stored, loaded.basis),
    generatedAt: stored && currentBasis(stored.basis) ? stored.generatedAt : null,
  };
}

export interface CustomerGrid {
  cards: CustomerCard[];
  stale: boolean;
  generatedAt: string | null;
  /** Customers whose icon should be fetched now (a site known, none stored, not tried lately). */
  fetchLogos: { id: string; host: string }[];
}

/** Days between icon attempts on a site that had none. */
export const LOGO_RETRY_DAYS = 14;

export async function loadCustomerGrid(db: SupabaseClient, orgId: string, viewer: { id: string; isAdmin: boolean }, withCustomers: boolean, now = new Date()): Promise<CustomerGrid> {
  const [b, customers, meetings] = await Promise.all([
    viewerBriefs(db, orgId, viewer.id, viewer.isAdmin).catch((err: Error) => {
      console.error(`customers: briefs: ${err.message}`.slice(0, 200));
      return null;
    }),
    withCustomers
      ? readCustomers(db, orgId).catch((err: Error) => {
          console.error(`customers: rows: ${err.message}`.slice(0, 200));
          return [] as CustomerRow[];
        })
      : Promise.resolve([] as CustomerRow[]),
    withCustomers
      ? db
          .from("meetings")
          .select("context_id, started_at")
          .eq("org_id", orgId)
          .eq("is_test", false)
          .not("context_id", "is", null)
          .order("started_at", { ascending: false })
          .limit(2000)
          .then((r) => ((r.data ?? []) as { context_id: string; started_at: string }[]).map((m) => ({ contextId: m.context_id, date: m.started_at.slice(0, 10) })))
      : Promise.resolve([]),
  ]);
  const cards = customerCards({ customers, meetings, briefs: b?.briefs ?? [], details: b?.details ?? [] });
  const cutoff = now.getTime() - LOGO_RETRY_DAYS * 86_400_000;
  const fetchLogos = customers
    .filter((c) => (c.website || c.domain) && !c.logo_at && (!c.logo_tried_at || Date.parse(c.logo_tried_at) < cutoff))
    .slice(0, 3)
    .map((c) => ({ id: c.id, host: (c.website || c.domain)! }));
  return { cards, stale: b?.stale ?? false, generatedAt: b?.generatedAt ?? null, fetchLogos };
}
