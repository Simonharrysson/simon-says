import { afterEach, describe, expect, it } from "vitest";
import {
  fullLoadTarget,
  holdPageLoad,
  isStale,
  markLoadingFresh,
  mayLoadFresh,
  MIN_CHECK_GAP_MS,
  noteChecking,
  noteServer,
  RELOADED_FOR,
  resetDeployment,
  shouldCheck,
  type Marks,
} from "./deployment";

const MINE = "dpl_old";

function storage(): Marks & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v) };
}

afterEach(() => resetDeployment());

describe("which deployment serves the site", () => {
  it("stale only once the server names another deployment", () => {
    expect(isStale(MINE)).toBe(false);
    noteServer(MINE);
    expect(isStale(MINE)).toBe(false);
    noteServer("dpl_new");
    expect(isStale(MINE)).toBe(true);
  });

  it("an empty or strange answer changes nothing", () => {
    noteServer("dpl_new");
    noteServer("");
    noteServer(undefined);
    noteServer(42);
    expect(isStale(MINE)).toBe(true);
  });

  it("inert without a build id (dev, tests): never stale, never asks", () => {
    noteServer("dpl_new");
    expect(isStale("")).toBe(false);
    expect(shouldCheck(Date.now(), "")).toBe(false);
    expect(mayLoadFresh(storage(), "")).toBe(false);
  });

  it("asks at most once a minute", () => {
    const t = 1_000_000_000;
    expect(shouldCheck(t, MINE)).toBe(true);
    noteChecking(t);
    expect(shouldCheck(t + 1000, MINE)).toBe(false);
    expect(shouldCheck(t + MIN_CHECK_GAP_MS, MINE)).toBe(true);
  });
});

describe("the full load on the next navigation", () => {
  it("only when stale", () => {
    const s = storage();
    expect(mayLoadFresh(s, MINE)).toBe(false);
    noteServer("dpl_new");
    expect(mayLoadFresh(s, MINE)).toBe(true);
  });

  it("never while something holds the page (a recording)", () => {
    noteServer("dpl_new");
    const release = holdPageLoad();
    const other = holdPageLoad();
    expect(mayLoadFresh(storage(), MINE)).toBe(false);
    release();
    release(); // twice is once
    expect(mayLoadFresh(storage(), MINE)).toBe(false);
    other();
    expect(mayLoadFresh(storage(), MINE)).toBe(true);
  });

  it("never twice for the same deployment: a load that still mismatches stops there", () => {
    const s = storage();
    noteServer("dpl_new");
    markLoadingFresh(s);
    expect(s.map.get(RELOADED_FOR)).toBe("dpl_new");
    // The page that loaded is still MINE (a cache, a wrong id): no second full load.
    expect(mayLoadFresh(s, MINE)).toBe(false);
    // A later deployment is a new reason.
    noteServer("dpl_newer");
    expect(mayLoadFresh(s, MINE)).toBe(true);
  });

  it("without session storage it still needs a click each time", () => {
    noteServer("dpl_new");
    expect(mayLoadFresh(null, MINE)).toBe(true);
    const broken: Marks = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    expect(mayLoadFresh(broken, MINE)).toBe(true);
    expect(() => markLoadingFresh(broken)).not.toThrow();
  });
});

describe("fullLoadTarget: which clicks are in-app navigations", () => {
  const here = "https://simonsays.harrysson.co/installningar#rost";
  const plain = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: false };
  const link = (href: string, more: Partial<{ target: string; hasDownload: boolean }> = {}) => ({ href, target: "", hasDownload: false, ...more });

  it("a plain click on another page of the site", () => {
    expect(fullLoadTarget(plain, link("/orgs"), here)).toBe("https://simonsays.harrysson.co/orgs");
    expect(fullLoadTarget(plain, link("https://simonsays.harrysson.co/hem?x=1"), here)).toBe("https://simonsays.harrysson.co/hem?x=1");
    expect(fullLoadTarget(plain, link("/installningar"), here)).toBe("https://simonsays.harrysson.co/installningar");
  });

  it("leaves everything else alone", () => {
    expect(fullLoadTarget({ ...plain, metaKey: true }, link("/orgs"), here)).toBeNull();
    expect(fullLoadTarget({ ...plain, ctrlKey: true }, link("/orgs"), here)).toBeNull();
    expect(fullLoadTarget({ ...plain, shiftKey: true }, link("/orgs"), here)).toBeNull();
    expect(fullLoadTarget({ ...plain, button: 1 }, link("/orgs"), here)).toBeNull();
    expect(fullLoadTarget({ ...plain, defaultPrevented: true }, link("/orgs"), here)).toBeNull();
    expect(fullLoadTarget(plain, link("/orgs", { target: "_blank" }), here)).toBeNull();
    expect(fullLoadTarget(plain, link("/orgs", { hasDownload: true }), here)).toBeNull();
    expect(fullLoadTarget(plain, link("https://example.com/"), here)).toBeNull();
    expect(fullLoadTarget(plain, link("mailto:a@b.se"), here)).toBeNull();
    // A hash on the same page stays in place.
    expect(fullLoadTarget(plain, link("/installningar#mejl"), here)).toBeNull();
    expect(fullLoadTarget(plain, link(""), here)).toBeNull();
  });

  it("an explicit _self is the same tab", () => {
    expect(fullLoadTarget(plain, link("/orgs", { target: "_self" }), here)).toBe("https://simonsays.harrysson.co/orgs");
  });
});
