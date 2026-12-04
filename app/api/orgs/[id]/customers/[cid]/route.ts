import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/**
 * A customer's website (0086). Kunder is gone (PR E): nothing in the app edits a customer any
 * more, so this answers 410 Gone for everyone and changes nothing. The data and tables stay.
 */
export function PATCH(): NextResponse {
  return NextResponse.json({ error: "gone" }, { status: 410, headers: { "cache-control": "no-store" } });
}
