import { describe, expect, it } from "vitest";
import type { Brief } from "@/lib/history/types";
import { customerCards } from "./cards";
import { findCustomer, monogram, normName, sameName } from "./match";

// Kunder, one concept (0085). Fictional companies only.

const brief = (subject: string, over: Partial<Brief> = {}): Brief => ({ subject, description: "Cykelverkstad", brief: "x", next: null, watch: [], meetings: ["p1"], ...over });
const detail = (date: string) => ({ meetings: [{ id: "p1", date, source: "import" as const, label: null, decisions: [], tasks: [] }] });

describe("same customer", () => {
  it("names: case, punctuation, company form; never a prefix or a longer form", () => {
    expect(normName("Bergvik Cykel AB")).toBe("bergvik cykel");
    expect(sameName("bergvik cykel ab", "Bergvik Cykel")).toBe(true);
    expect(sameName("Bergvik", "Bergvik Cykel")).toBe(false);
    expect(sameName("Revelo", "Revelo Förvärv")).toBe(false);
    expect(sameName("Berg", "Bergvik")).toBe(false);
  });

  it("finds by exact name, then the exact name a domain gives; nothing else", () => {
    const cs = [
      { id: "1", name: "Bergvik Cykel", domain: null },
      { id: "2", name: "tallbo.se", domain: "tallbo.se" },
      { id: "3", name: "Bergvik", domain: null },
    ];
    expect(findCustomer("Bergvik", cs)?.id).toBe("3");
    expect(findCustomer("Tallbo", cs)?.id).toBe("2");
    expect(findCustomer("Bergvik Cykel AB", cs)?.id).toBe("1");
    expect(findCustomer("Bergvik Cykel Nacka", cs)).toBeNull();
    expect(findCustomer("Skatteverket", cs)).toBeNull();
  });

  it("monogram: two letters", () => {
    expect(monogram("Bergvik Cykel")).toBe("BC");
    expect(monogram("Tallbo")).toBe("TA");
    expect(monogram("")).toBe("?");
  });
});

describe("customerCards", () => {
  const customers = [
    { id: "c1", name: "Tallbo", domain: "tallbo.se", website: "tallbo.se", logo_at: null },
    { id: "c2", name: "Kvarnen", domain: "kvarnen.se", website: null, logo_at: "2026-11-30T10:00:00Z" },
  ];

  it("one card per customer: briefs join the customer they were linked to (by id only), the rest stand alone; newest meeting first", () => {
    const cards = customerCards({
      customers,
      meetings: [
        { contextId: "c2", date: "2026-11-02" },
        { contextId: "c2", date: "2026-10-01" },
      ],
      briefs: [brief("Tallbo Sport", { customerId: "c1" }), brief("Bergvik Cykel"), brief("Something", { customerId: "c2" }), brief("Tallbo", { customerId: null })],
      details: [detail("2026-11-20"), detail("2026-11-25"), detail("2026-09-01"), detail("2026-08-01")],
    });
    // "Tallbo" without an id is NOT joined to the customer Tallbo by its name.
    expect(cards.map((c) => [c.name, c.id, c.lastMet])).toEqual([
      ["Bergvik Cykel", null, "2026-11-25"],
      ["Tallbo", "c1", "2026-11-20"],
      ["Kvarnen", "c2", "2026-11-02"],
      ["Tallbo", null, "2026-08-01"],
    ]);
    expect(cards[1].brief?.subject).toBe("Tallbo Sport");
    expect(cards[2]).toMatchObject({ logoAt: "2026-11-30T10:00:00Z", website: "kvarnen.se", description: "Cykelverkstad" });
  });

  it("no customers and no briefs: no cards; a customer without a brief is still a card", () => {
    expect(customerCards({ customers: [], meetings: [], briefs: [], details: [] })).toEqual([]);
    expect(customerCards({ customers: customers.slice(0, 1), meetings: [], briefs: [], details: [] })).toHaveLength(1);
  });
});
