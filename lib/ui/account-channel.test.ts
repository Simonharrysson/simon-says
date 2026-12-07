import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { accountTag, consumeSignedOutFlag, holdAccount, releaseAccount } from "./account-channel";

// A small browser: one tab's window/document over a storage shared by "tabs".
function fakeTab(store: Map<string, string>, jar: { cookie: string }) {
  const winListeners = new Map<string, Set<(e: unknown) => void>>();
  const docListeners = new Map<string, Set<(e: unknown) => void>>();
  const on = (m: typeof winListeners) => (type: string, fn: (e: unknown) => void) => {
    if (!m.has(type)) m.set(type, new Set());
    m.get(type)!.add(fn);
  };
  const off = (m: typeof winListeners) => (type: string, fn: (e: unknown) => void) => m.get(type)?.delete(fn);
  const doc = { visibilityState: "visible", addEventListener: on(docListeners), removeEventListener: off(docListeners) };
  Object.defineProperty(doc, "cookie", {
    get: () => jar.cookie,
    set: (v: string) => {
      const [pair, ...attrs] = v.split("; ");
      const [name] = pair.split("=");
      const rest = jar.cookie.split("; ").filter((c) => c && !c.startsWith(`${name}=`));
      if (!attrs.includes("max-age=0")) rest.push(pair);
      jar.cookie = rest.join("; ");
    },
  });
  const session = new Map<string, string>();
  const win = {
    sessionStorage: {
      getItem: (k: string) => session.get(k) ?? null,
      setItem: (k: string, v: string) => session.set(k, v),
    },
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    },
    addEventListener: on(winListeners),
    removeEventListener: off(winListeners),
  };
  return {
    win,
    doc,
    use() {
      vi.stubGlobal("window", win);
      vi.stubGlobal("document", doc);
    },
    storageEvent(key: string | null) {
      for (const fn of winListeners.get("storage") ?? []) fn({ key });
    },
    show() {
      doc.visibilityState = "visible";
      for (const fn of docListeners.get("visibilitychange") ?? []) fn({});
    },
  };
}

describe("account channel", () => {
  let store: Map<string, string>;
  let jar: { cookie: string };
  beforeEach(() => {
    store = new Map();
    jar = { cookie: "" };
  });
  afterEach(() => vi.unstubAllGlobals());

  it("another tab signing in as someone else reloads this one; the same account does not", () => {
    const a = fakeTab(store, jar);
    const reload = vi.fn();
    a.use();
    holdAccount("user-a", reload);
    expect(store.get("simon-says-account")).toBe(accountTag("user-a"));

    store.set("simon-says-account", accountTag("user-a"));
    a.storageEvent("simon-says-account");
    expect(reload).not.toHaveBeenCalled();

    store.set("simon-says-account", accountTag("user-b"));
    a.storageEvent("simon-says-account");
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("a sign-out landing in another tab reloads every signed-in tab", () => {
    const a = fakeTab(store, jar);
    const reload = vi.fn();
    a.use();
    holdAccount("user-a", reload);

    // Tab B: the sign-out's server action set the flag; its landing page consumes it.
    const b = fakeTab(store, jar);
    b.use();
    jar.cookie = `ss_utloggad=${accountTag("user-a")}`;
    consumeSignedOutFlag();
    expect(jar.cookie).toBe("");
    expect(store.has("simon-says-account")).toBe(false);

    a.use();
    a.storageEvent("simon-says-account");
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("a tab that missed the event checks again when shown", () => {
    const a = fakeTab(store, jar);
    const reload = vi.fn();
    a.use();
    holdAccount("user-a", reload);
    a.doc.visibilityState = "hidden";
    releaseAccount(); // no storage event reaches it
    expect(reload).not.toHaveBeenCalled();
    a.show();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("no flag: nothing is released", () => {
    const a = fakeTab(store, jar);
    a.use();
    holdAccount("user-a", vi.fn());
    consumeSignedOutFlag();
    expect(store.get("simon-says-account")).toBe(accountTag("user-a"));
  });

  it("signing in drops a leftover flag, so it can't release the new account later", () => {
    const a = fakeTab(store, jar);
    a.use();
    jar.cookie = `ss_utloggad=${accountTag("user-a")}`;
    holdAccount("user-b", vi.fn());
    expect(jar.cookie).toBe("");
    consumeSignedOutFlag();
    expect(store.get("simon-says-account")).toBe(accountTag("user-b"));
  });

  it("a page of the signed-out account still loading reloads instead of claiming it again", () => {
    const a = fakeTab(store, jar);
    a.use();
    jar.cookie = `ss_utloggad=${accountTag("user-a")}`;
    const reload = vi.fn();
    holdAccount("user-a", reload);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(store.has("simon-says-account")).toBe(false);
    expect(jar.cookie).toBe(`ss_utloggad=${accountTag("user-a")}`);
    // Signed in as the same account again before any page took the flag: no reload loop.
    const again = vi.fn();
    holdAccount("user-a", again);
    expect(again).not.toHaveBeenCalled();
    expect(store.get("simon-says-account")).toBe(accountTag("user-a"));
  });

  it("the claim holds a tag, never the raw id", () => {
    const a = fakeTab(store, jar);
    a.use();
    holdAccount("3f1c0a52-0000-4000-8000-000000000001", vi.fn());
    expect(store.get("simon-says-account")).not.toContain("3f1c0a52");
  });

  it("stops listening when released by its owner", () => {
    const a = fakeTab(store, jar);
    const reload = vi.fn();
    a.use();
    const stop = holdAccount("user-a", reload);
    stop();
    store.set("simon-says-account", accountTag("user-b"));
    a.storageEvent("simon-says-account");
    a.show();
    expect(reload).not.toHaveBeenCalled();
  });
});
