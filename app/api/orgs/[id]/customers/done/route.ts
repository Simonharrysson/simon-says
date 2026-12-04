import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/**
 * "Gjort ✓" on a promise in the customer briefs (0086), and its undo. Kunder is gone (PR E): no
 * brief shows a promise any more, so both answer 410 Gone and change nothing. The rows stay.
 */
const gone = () => NextResponse.json({ error: "gone" }, { status: 410, headers: { "cache-control": "no-store" } });

export function POST(): NextResponse {
  return gone();
}

export function DELETE(): NextResponse {
  return gone();
}
