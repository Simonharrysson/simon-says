// Which top-rail section a path belongs to (components/views/AppNav.tsx). Pure, for tests.
//
// Organisationer (0072): Hem · Privat · Organisationer · Konto. Every org, förening or företag,
// lives under /orgs; an old /foretag link redirects there (next.config.ts) and still marks it.

export type NavSection = "/hem" | "/privat" | "/orgs" | "/installningar";

const PREFIXES: NavSection[] = ["/hem", "/privat", "/orgs", "/installningar"];

const under = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}/`);

export function navSection(path: string): NavSection | undefined {
  if (under(path, "/foretag")) return "/orgs";
  return PREFIXES.find((prefix) => under(path, prefix));
}
