import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Static guards for live signals (0100_realtime.sql): Simon's rule is no login token in the
// browser and no minted JWTs; a signal must never block a write.

const root = join(__dirname, "..", "..");
const migration = readFileSync(join(root, "supabase/migrations/0100_realtime.sql"), "utf8");

describe("live signals: guards", () => {
  it("there is no token endpoint", () => {
    expect(existsSync(join(root, "app/api/realtime/token/route.ts"))).toBe(false);
    expect(existsSync(join(root, "app/api/realtime"))).toBe(false);
  });

  it("the browser side never asks for or holds a login token", () => {
    for (const f of readdirSync(join(root, "lib/realtime")).filter((n) => n.endsWith(".ts") && !n.endsWith(".test.ts"))) {
      const src = readFileSync(join(root, "lib/realtime", f), "utf8");
      expect(src, f).not.toMatch(/access_?token|getSession|setAuth|api\/realtime\/token/i);
      expect(src, f).not.toMatch(/SERVICE_ROLE/);
    }
  });

  it("listens on public channels by secret topic, never a guessable meeting id", () => {
    const browser = readFileSync(join(root, "lib/realtime/browser.ts"), "utf8");
    expect(browser).toMatch(/private: false/);
    expect(migration).toMatch(/gen_random_bytes\(24\)/);
    expect(migration).not.toMatch(/'meeting:'\s*\|\|/);
  });

  it("every realtime.send sits in its own exception block", () => {
    const sends = [...migration.matchAll(/realtime\.send\(/g)];
    expect(sends.length).toBeGreaterThan(0);
    for (const m of sends) {
      const before = migration.slice(0, m.index);
      const after = migration.slice(m.index);
      // The nearest block opened before the call is closed by an exception handler after it.
      expect(before.lastIndexOf("begin")).toBeGreaterThan(before.lastIndexOf("end;"));
      expect(after.indexOf("exception when others then")).toBeLessThan(after.indexOf("end;"));
    }
  });

  it("no table joins the supabase_realtime publication", () => {
    expect(migration).not.toMatch(/alter publication/i);
  });

  it("every sign-out and account switch goes through SignOutForm (it resets the live listens)", () => {
    const walk = (dir: string): string[] =>
      readdirSync(join(root, dir), { withFileTypes: true }).flatMap((d) =>
        d.isDirectory() ? walk(join(dir, d.name)) : d.name.endsWith(".tsx") ? [join(dir, d.name)] : [],
      );
    const files = [...walk("components"), ...walk("app")].filter((f) => !f.startsWith("components/design"));
    let uses = 0;
    for (const f of files) {
      const src = readFileSync(join(root, f), "utf8");
      expect(src, f).not.toMatch(/<form[^>]*action=\{[^}]*(signOut|switchAccount)/);
      uses += (src.match(/<SignOutForm/g) ?? []).length;
    }
    expect(uses).toBeGreaterThanOrEqual(5);
  });
});
