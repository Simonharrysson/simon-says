import { notFound, redirect } from "next/navigation";
import { isUuid } from "@/lib/db/ids";
import { orgTabHref } from "@/lib/orgs/tabs";

export const dynamic = "force-dynamic";

/**
 * The old customer page (0050, 0086). The org page is about meetings (PR E: one kind of
 * organisation), so nothing customer-specific shows: an old link lands on Möten, where the org
 * page does its own sign-in and member checks. The customer data and tables stay untouched.
 */
export default async function CustomerPage({ params }: { params: Promise<{ id: string; contextId: string }> }) {
  const { id, contextId } = await params;
  if (!isUuid(id) || !isUuid(contextId)) notFound();
  redirect(orgTabHref(id, "moten"));
}
