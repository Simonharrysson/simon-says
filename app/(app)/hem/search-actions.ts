"use server";

import { askMeetings, MAX_QUESTION, type AskOutcome } from "@/lib/search/ask";
import type { SearchResult } from "@/lib/search/query";
import { searchAsUser, takeAskQuota } from "@/lib/search/read";
import { ensurePrivatSpace } from "@/lib/privat/space";
import { createSupabaseServerClient } from "@/lib/supabase/server";

// Sök and Fråga on Hem (0101), for the signed-in user only: the search runs on the user's own
// client (search_meetings reads auth.uid()), so nothing here decides who sees what.

export type SearchOutcome = { ok: true; results: SearchResult[] } | { ok: false };

export async function searchMeetingsAction(query: string): Promise<SearchOutcome> {
  if (typeof query !== "string" || query.length > MAX_QUESTION) return { ok: false };
  const db = await createSupabaseServerClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return { ok: false };
  try {
    return { ok: true, results: await searchAsUser(db, query, { all: true }) };
  } catch (err) {
    console.error(`search action: ${(err as Error).message}`.slice(0, 200));
    return { ok: false };
  }
}

export async function askMeetingsAction(question: string): Promise<AskOutcome> {
  if (typeof question !== "string" || question.length > MAX_QUESTION) return { state: "short" };
  const db = await createSupabaseServerClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return { state: "error" };
  return askMeetings(question, {
    search: (q) => searchAsUser(db, q, { all: false, limit: 15 }),
    takeQuota: () => takeAskQuota(user.id),
    // The asker's own ledger row, never an org whose meeting was quoted.
    ledgerOrg: () => ensurePrivatSpace(db),
  });
}
