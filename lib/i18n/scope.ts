import type { Messages } from "@/lib/i18n/messages";

// Which UI strings a page's client components get. By default the root layout's
// NextIntlClientProvider passes the whole catalogue into every page (next-intl 4 inherits it), so a
// page carries the strings of features it never shows. The read-only share link (/p, 0092) is seen
// by strangers: it gets only what its client components use (the shell's "common", the protocol's
// "document" without the meeting page's sharing popover). The proxy sets SCOPE_HEADER on the
// request (and strips any value a client sent); the root layout reads it.

export const SCOPE_HEADER = "x-simon-says-scope";

export type MessageScope = "share";

/** The scope of a path, or null for the full catalogue. */
export function scopeOf(pathname: string): MessageScope | null {
  return /^\/p(\/|$)/.test(pathname) ? "share" : null;
}

/** The messages a scope sends to the client. */
export function scopedMessages(all: Messages, scope: MessageScope): Partial<Messages> {
  if (scope === "share") {
    const { share: _popover, ...document } = all.document;
    return { common: all.common, document: document as Messages["document"] };
  }
  return all;
}
