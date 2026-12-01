import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { BriefTier } from "@/lib/history/briefs-input";
import type { Brief } from "@/lib/history/types";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { findCustomer } from "./match";

// Every subject in the briefs is a customer (0085): before a tier's briefs are stored, each
// subject is linked to its `contexts` row, made when missing. Service role (the caller built the
// briefs from what the viewer may read, and the row's tier says who may read it):
// - a Simon Says meeting in the brief that has a customer → that customer;
// - else a customer the tier may use, by name or domain (findCustomer). A shared tier widens a
//   narrower customer to itself ('alla' briefs show the name to every member anyway; 'admins' to
//   every admin); a private tier ('user:<id>') never takes another admin's private customer;
// - else a new customer with the brief's tier ('admins' for an 'alla' subject that rests on a Simon
//   Says meeting: not every member may see that meeting).
// Only in orgs with Kunder (0072); never deletes or merges rows (meetings cascade on delete).

interface Row {
  id: string;
  name: string;
  domain: string | null;
  website: string | null;
  tier: string | null;
}

const RANK: Record<string, number> = { alla: 0, admins: 1 };
const rank = (tier: string | null) => (tier === null ? 0 : (RANK[tier] ?? 2));

/** Can a brief of `tier` use a customer of `rowTier`? (Its meeting rule aside.) */
export function usable(rowTier: string | null, tier: BriefTier): boolean {
  if (tier === "alla" || tier === "admins") return true;
  return rowTier === null || rowTier === "alla" || rowTier === "admins" || rowTier === tier;
}

/** The tier a used customer should have after a brief of `tier` named it: the wider of the two (null stays null unless the brief is for everyone). */
export function widened(rowTier: string | null, tier: BriefTier): string | null {
  if (tier === "alla") return "alla";
  if (rowTier === null) return null;
  return rank(tier) < rank(rowTier) ? tier : rowTier;
}

export async function linkBriefCustomers(orgId: string, tier: BriefTier, briefs: Brief[], db: SupabaseClient = supabaseAdmin()): Promise<Brief[]> {
  if (!briefs.length) return briefs;
  const org = await db.from("orgs").select("kind, customers_enabled").eq("id", orgId).maybeSingle();
  const o = org.data as { kind?: string; customers_enabled?: boolean } | null;
  if (org.error || !o || o.kind === "privat" || !o.customers_enabled) return briefs;

  const ctx = await db.from("contexts").select("id, name, domain, website, tier").eq("org_id", orgId).limit(2000);
  if (ctx.error) {
    // Before 0085 is applied (no tier column): briefs are stored without customers.
    console.error(`customers: link: ${ctx.error.code ?? ctx.error.message}`.slice(0, 200));
    return briefs;
  }
  const rows = (ctx.data ?? []) as Row[];
  const meetingIds = [...new Set(briefs.flatMap((b) => b.meetings))];
  // The briefs' Simon Says meetings (and their customer, when they have one).
  const own = new Map<string, string>();
  const ownIds = new Set<string>();
  if (meetingIds.length) {
    const { data } = await db.from("meetings").select("id, context_id").eq("org_id", orgId).in("id", meetingIds.slice(0, 500));
    for (const m of (data ?? []) as { id: string; context_id: string | null }[]) {
      ownIds.add(m.id);
      if (m.context_id) own.set(m.id, m.context_id);
    }
  }

  const out: Brief[] = [];
  const taken = new Set<string>();
  for (const b of briefs) {
    // A Simon Says meeting is read by those who can see it (groups, private meetings), not by
    // every member: a subject that rests on one never becomes an 'alla' customer (admins instead;
    // whoever sees the meeting still gets the card from their own brief).
    const tierFor: BriefTier = tier === "alla" && b.meetings.some((id) => ownIds.has(id)) ? "admins" : tier;
    let row: Row | null = null;
    const viaMeeting = b.meetings.map((id) => own.get(id)).find(Boolean);
    if (viaMeeting) row = rows.find((r) => r.id === viaMeeting) ?? null;
    if (!row) row = findCustomer(b.subject, rows.filter((r) => usable(r.tier, tierFor) && !taken.has(r.id)));
    if (row) {
      const patch: Record<string, unknown> = {};
      const next = viaMeeting && row.id === viaMeeting ? row.tier : widened(row.tier, tierFor);
      if (next !== row.tier) patch.tier = next;
      if (b.website && !row.website) patch.website = b.website;
      if (Object.keys(patch).length) {
        const { error } = await db.from("contexts").update(patch).eq("id", row.id);
        if (error) console.error(`customers: widen: ${error.code ?? error.message}`.slice(0, 200));
        else Object.assign(row, patch);
      }
    } else {
      const ins = await db
        .from("contexts")
        .insert({ org_id: orgId, name: b.subject.slice(0, 80), tier: tierFor, website: b.website ?? null })
        .select("id, name, domain, website, tier")
        .single();
      if (!ins.error) {
        row = ins.data as Row;
        rows.push(row);
      } else if (ins.error.code === "23505") {
        // The name is taken in a namespace this tier can't use (or a build raced us): no customer.
        const again = await db.from("contexts").select("id, name, domain, website, tier").eq("org_id", orgId).ilike("name", b.subject.slice(0, 80)).limit(5);
        row = ((again.data ?? []) as Row[]).find((r) => usable(r.tier, tierFor)) ?? null;
      } else console.error(`customers: create: ${ins.error.code ?? ins.error.message}`.slice(0, 200));
    }
    if (row) taken.add(row.id);
    out.push({ ...b, customerId: row?.id ?? null });
  }
  return out;
}
