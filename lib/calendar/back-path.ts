import { isUuid } from "@/lib/db/ids";

/**
 * Where "Koppla kalender" may return: Inställningar, an org page, its Inställningar tab or its Kom
 * igång guide (0073), exactly these paths (never a query string: the result is added as `?kalender=`).
 */
export function calendarBackPath(raw: unknown): string {
  const v = typeof raw === "string" ? raw : "";
  if (v === "/installningar") return v;
  const m = v.match(/^\/orgs\/([0-9a-f-]{36})(\/installningar|\/kom-igang)?$/);
  return m && isUuid(m[1]) ? v : "/installningar";
}
