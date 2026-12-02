import { describe, expect, it } from "vitest";
import { normLabel } from "@/lib/agenda/scan";
import { inLegacyCheckinSpan, isCheckinLabel, isLegacyCheckin, legacyCheckinSpan } from "./legacy-checkin";

describe("LEGACY Må-runda (meetings started before the removal)", () => {
  it("isLegacyCheckin: only a stored checkin role on that anchor", () => {
    expect(isLegacyCheckin({ "ag-2": "checkin" }, "ag-2")).toBe(true);
    expect(isLegacyCheckin({ "ag-2": "checkin" }, "ag-3")).toBe(false);
    expect(isLegacyCheckin({ "ag-2": "procedural" }, "ag-2")).toBe(false);
    expect(isLegacyCheckin(null, "ag-2")).toBe(false);
    expect(isLegacyCheckin({ "ag-2": "checkin" }, null)).toBe(false);
  });

  it("legacyCheckinSpan: a known window, an open one capped, a searching one over-masked, none without a start", () => {
    expect(legacyCheckinSpan({ startMs: 60_000, endMs: 90_000, closed: true, failures: 0 })).toEqual({ fromMs: 60_000, toMs: 90_000 });
    expect(legacyCheckinSpan({ startMs: 60_000, endMs: null, closed: false, failures: 0 })).toEqual({ fromMs: 60_000, toMs: 60_000 + 20 * 60_000 });
    expect(legacyCheckinSpan({ startMs: null, endMs: null, closed: false, failures: 0 })).toEqual({ fromMs: 0, toMs: 50 * 60_000 });
    expect(legacyCheckinSpan({ startMs: null, endMs: null, closed: true, failures: 3 })).toBeNull();
    expect(legacyCheckinSpan(null)).toBeNull();
    expect(legacyCheckinSpan("x")).toBeNull();
  });

  it("inLegacyCheckinSpan: start inclusive, end exclusive", () => {
    const span = { fromMs: 1000, toMs: 2000 };
    expect([999, 1000, 1999, 2000].map((ms) => inLegacyCheckinSpan(span, ms))).toEqual([false, true, true, false]);
    expect(inLegacyCheckinSpan(null, 1000)).toBe(false);
  });

  it("isCheckinLabel: v1's words for an imported protocol's Må-runda", () => {
    for (const l of ["Må-runda", "2. Incheckning", "Hur mår alla?", "Check-in"]) expect(isCheckinLabel(normLabel(l)), l).toBe(true);
    for (const l of ["Ekonomi", "Godkänn dagordning", "Mål för året"]) expect(isCheckinLabel(normLabel(l)), l).toBe(false);
  });
});
