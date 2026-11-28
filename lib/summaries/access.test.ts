import { describe, expect, it } from "vitest";
import { accessFor } from "./send";

const origin = "https://simonsays.example";
const m = { id: "m1", org_id: "o1", doc_id: null, started_by: "u-start" };

describe("the summary mail's button for a meeting without a Doc (0074)", () => {
  it("goes to the meeting page for everyone, never to a Docs link", () => {
    const member = accessFor({ userId: "u2" }, m, new Set(), origin, "Åsa");
    expect(member).toEqual({ href: `${origin}/orgs/o1/mote/m1`, note: null });
    const starter = accessFor({ userId: "u-start" }, m, new Set(), origin, "Åsa");
    expect(starter.href).toBe(`${origin}/orgs/o1/mote/m1`);
    const other = accessFor({ userId: null }, m, new Set(), origin, "Åsa");
    expect(other.href).toBe(`${origin}/orgs/o1/mote/m1`);
    expect(other.note).toMatch(/Simon Says/);
    for (const a of [member, starter, other]) expect(a.href).not.toMatch(/docs\.google|null/);
  });

  it("a meeting with a Doc keeps today's links", () => {
    const withDoc = { ...m, doc_id: "abcdefghij1234567890" };
    expect(accessFor({ userId: "u-start" }, withDoc, new Set(), origin, "Åsa").href).toMatch(/docs\.google\.com/);
  });
});
