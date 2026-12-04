import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { ASK_DAILY_LIMIT, searchTerms, toResults, type SearchResult } from "./query";

// Sök and Fråga's reads (0101). The search runs on the caller's own client (the signed-in user's
// JWT: search_meetings reads auth.uid()) or, for MCP, the service role for an explicit user
// (mcp_search_meetings acts as that user). Neither path restates a visibility rule.

export const SEARCH_LIMIT = 20;

/** The user's meetings matching `input`: every word (Sök) or any word (Fråga). */
export async function searchAsUser(db: SupabaseClient, input: string, opts: { all: boolean; limit?: number }): Promise<SearchResult[]> {
  const terms = searchTerms(input);
  if (!terms.length) return [];
  const { data, error } = await db.rpc("search_meetings", { p_terms: terms, p_all: opts.all, p_limit: opts.limit ?? SEARCH_LIMIT });
  if (error) throw new Error(`search: ${error.message}`);
  return toResults(data);
}

/** The same for MCP: the service role, as `userId`. */
export async function searchForUser(admin: SupabaseClient, userId: string, input: string, opts: { all: boolean; limit?: number }): Promise<SearchResult[]> {
  const terms = searchTerms(input);
  if (!terms.length) return [];
  const { data, error } = await admin.rpc("mcp_search_meetings", { p_user: userId, p_terms: terms, p_all: opts.all, p_limit: opts.limit ?? SEARCH_LIMIT });
  if (error) throw new Error(`search: ${error.message}`);
  return toResults(data);
}

/** One of the user's Fråga questions today (a UTC-day window of mcp_rate_take, 0060). */
export async function takeAskQuota(userId: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin().rpc("mcp_rate_take", { p_key: `ask:${userId}`, p_limit: ASK_DAILY_LIMIT, p_seconds: 86_400 });
  if (error) throw new Error(`ask quota: ${error.message}`);
  return data === true;
}
