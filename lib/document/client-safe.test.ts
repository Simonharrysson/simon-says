import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// The Vercel build broke once because a client component reached googleapis through
// lib/document/model.ts → lib/docs/format-render.ts → lib/docs/notes.ts → lib/google/docs.ts.
// This walks the value imports (not `import type`) of every client-reachable module and fails
// when one of them reaches a server-only package. A "use server" file is a boundary: client
// code calls it over the network, so its imports never ship to the browser.

const root = path.resolve(__dirname, "../..");
const SERVER_ONLY = /googleapis|google-auth-library|^server-only$|^(node:)?fs$|^(node:)?child_process$/;
const IMPORT = /^\s*(?:import|export)\s+(?!type\b)[^;]*?from\s+["']([^"']+)["']/gm;
const SIDE_EFFECT = /^\s*import\s+["']([^"']+)["']/gm;

function resolveSpec(from: string, spec: string): { file: string } | { pkg: string } | null {
  let p: string;
  if (spec.startsWith("@/")) p = path.join(root, spec.slice(2));
  else if (spec.startsWith(".")) p = path.resolve(path.dirname(from), spec);
  else return { pkg: spec };
  for (const ext of ["", ".ts", ".tsx", "/index.ts", "/index.tsx"]) {
    const f = p + ext;
    if (fs.existsSync(f) && fs.statSync(f).isFile()) return { file: f };
  }
  return null;
}

const isUseServer = (src: string) => /^\s*["']use server["']/.test(src);
const isUseClient = (src: string) => /^\s*["']use client["']/.test(src);

function violations(entries: string[]): string[] {
  const seen = new Set<string>();
  const bad: string[] = [];
  const walk = (file: string, chain: string[]) => {
    if (seen.has(file)) return;
    seen.add(file);
    const src = fs.readFileSync(file, "utf8");
    const rel = path.relative(root, file);
    if (chain.length && isUseServer(src)) return;
    for (const m of [...src.matchAll(IMPORT), ...src.matchAll(SIDE_EFFECT)]) {
      const r = resolveSpec(file, m[1]);
      if (!r) continue;
      if ("pkg" in r) {
        if (SERVER_ONLY.test(r.pkg)) bad.push([...chain, rel, r.pkg].join(" → "));
        continue;
      }
      walk(r.file, [...chain, rel]);
    }
  };
  for (const e of entries) walk(path.join(root, e), []);
  return bad;
}

function clientFilesUsing(pattern: RegExp): string[] {
  const out: string[] = [];
  const visit = (dir: string) => {
    for (const d of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = path.join(dir, d.name);
      if (d.isDirectory()) visit(rel);
      else if (/\.tsx?$/.test(d.name) && !/\.test\.tsx?$/.test(d.name)) {
        const src = fs.readFileSync(path.join(root, rel), "utf8");
        if (isUseClient(src) && pattern.test(src)) out.push(rel);
      }
    }
  };
  for (const dir of ["app", "components", "lib"]) if (fs.existsSync(path.join(root, dir))) visit(dir);
  return out;
}

describe("client-safe modules", () => {
  it("never reach googleapis, google-auth-library, fs or child_process", () => {
    const entries = [
      "lib/meetings/start-preview.ts",
      "lib/document/model.ts",
      ...clientFilesUsing(/lib\/document\/|lib\/meetings\/start-preview/),
    ];
    expect(entries.length).toBeGreaterThan(2);
    expect(violations(entries)).toEqual([]);
  });

  it("the walk does catch a server module", () => {
    // Guard against a walk that silently checks nothing.
    expect(violations(["lib/docs/notes.ts"]).length).toBeGreaterThan(0);
  });
});
