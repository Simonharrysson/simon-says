import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Prod's default privileges no longer give the service role access to new tables, while the local
// and CI database's still do — so a table the server reads directly but never grants passes every
// test and then fails on prod with "permission denied" (0103 → 0105: "Logga in i appen" broke).
// This guard is static: every table created from FIRST_CHECKED on that server code reaches with
// .from("…") must get an explicit grant to service_role in some migration. Tables only reached
// through security-definer functions need no grant and are not affected.

const FIRST_CHECKED = 103;
const ROOT = join(__dirname, "..");
const MIGRATIONS = join(ROOT, "supabase", "migrations");

function migrations(): { n: number; sql: string }[] {
  return readdirSync(MIGRATIONS)
    .filter((f) => /^\d{4}_.*\.sql$/.test(f))
    .map((f) => ({ n: Number(f.slice(0, 4)), sql: readFileSync(join(MIGRATIONS, f), "utf8") }));
}

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) sourceFiles(p, out);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

/** Tables the server reaches directly with supabase-js .from("…"). */
function tablesUsedInCode(): Set<string> {
  const used = new Set<string>();
  for (const f of [...sourceFiles(join(ROOT, "lib")), ...sourceFiles(join(ROOT, "app"))]) {
    for (const m of readFileSync(f, "utf8").matchAll(/\.from\(\s*["'`]([a-z_][a-z0-9_]*)["'`]\s*\)/g)) used.add(m[1]);
  }
  return used;
}

export function tablesCreated(sql: string): string[] {
  return [...sql.matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?public\.([a-z_][a-z0-9_]*)/gi)].map((m) => m[1].toLowerCase());
}

export function grantsServiceRole(sql: string, table: string): boolean {
  const re = new RegExp(`grant\\s+[^;]*\\bon\\s+(?:table\\s+)?public\\.${table}\\b[^;]*\\bto\\s+[^;]*\\bservice_role\\b`, "i");
  return re.test(sql);
}

describe("db grants guard", () => {
  it("parses create table and grant statements", () => {
    expect(tablesCreated("create table public.a_b (x int);\ncreate table if not exists public.c (y int);")).toEqual(["a_b", "c"]);
    expect(grantsServiceRole("grant select, insert on table public.t to service_role;", "t")).toBe(true);
    expect(grantsServiceRole("grant select on public.t to authenticated, service_role;", "t")).toBe(true);
    expect(grantsServiceRole("revoke all on public.t from anon, authenticated;", "t")).toBe(false);
    expect(grantsServiceRole("grant select on table public.t_other to service_role;", "t")).toBe(false);
    expect(grantsServiceRole("grant execute on function public.t() to service_role;", "t")).toBe(false);
  });

  it("every newer table the server reads directly is granted to service_role", () => {
    const all = migrations();
    const allSql = all.map((m) => m.sql).join("\n");
    const used = tablesUsedInCode();
    const missing = all
      .filter((m) => m.n >= FIRST_CHECKED)
      .flatMap((m) => tablesCreated(m.sql))
      .filter((t) => used.has(t) && !grantsServiceRole(allSql, t));
    expect(missing).toEqual([]);
  });
});
