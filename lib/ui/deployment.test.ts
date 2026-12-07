import { afterEach, describe, expect, it } from "vitest";
import {
  holdPageLoad,
  isStale,
  markLoadingFresh,
  mayLoadFresh,
  MIN_CHECK_GAP_MS,
  noteChecking,
  noteServer,
  popLeavesPage,
  RELOADED_FOR,
  resetDeployment,
  shouldCheck,
  type Marks,
  willLoadFresh,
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

describe("willLoadFresh: is prefetching ahead wasted?", () => {
  it("only while stale and the loop guard is unspent; holds don't matter", () => {
    const s = storage();
    expect(willLoadFresh(s, MINE)).toBe(false);
    noteServer("dpl_new");
    expect(willLoadFresh(s, MINE)).toBe(true);
    const release = holdPageLoad();
    expect(willLoadFresh(s, MINE)).toBe(true);
    release();
  });

  it("once the guard is spent, prefetching comes back for the tab's lifetime", () => {
    const s = storage();
    noteServer("dpl_new");
    markLoadingFresh(s);
    expect(willLoadFresh(s, MINE)).toBe(false);
  });
});

describe("popLeavesPage: back/forward", () => {
  it("another page (path or search) loads in full; a hash-only step stays", () => {
    expect(popLeavesPage("/orgs", "/hem")).toBe(true);
    expect(popLeavesPage("/orgs/x", "/orgs/x?flik=moten")).toBe(true);
    expect(popLeavesPage("/installningar", "/installningar")).toBe(false);
  });
});
