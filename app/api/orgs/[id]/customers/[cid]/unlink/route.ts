import { NextResponse, type NextRequest } from "next/server";
import { apiT } from "@/lib/i18n/api";
import { customerAccess } from "@/lib/customers/route-kit";
import { unlinkSubject } from "@/lib/customers/unlink";

export const dynamic = "force-dynamic";

const noStore = { "cache-control": "no-store" };
const fail = (error: string, status: number, message: string) => NextResponse.json({ error, message }, { status, headers: noStore });

/** "Inte denna kund" (0085, admins): the brief subject `{ subject }` is not this customer, for good. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string; cid: string }> }) {
  const t = apiT(request);
  const { id, cid } = await params;
  const access = await customerAccess(id, cid);
  if (!access.ok) return access.status === 401 ? fail("unauthenticated", 401, t("api.unauthenticated")) : fail("not_found", 404, t("api.customerNotFound"));
  if (access.role !== "admin") return fail("forbidden", 403, t("api.customerAdminsOnly"));
  const body = (await request.json().catch(() => null)) as { subject?: unknown } | null;
  const subject = typeof body?.subject === "string" ? body.subject.trim() : "";
  if (!subject || subject.length > 80) return fail("bad_request", 400, t("api.customerSaveFailed"));
  if (!(await unlinkSubject(id, cid, subject, access.user.id))) return fail("save_failed", 500, t("api.customerSaveFailed"));
  return NextResponse.json({ ok: true }, { headers: noStore });
}
