import { describe, expect, it } from "vitest";
import { PATCH } from "./[cid]/route";
import { DELETE, POST } from "./done/route";

// PR E: the customer edit endpoints are gone (410) for everyone; nothing is read or written.
describe("customer endpoints after Kunder", () => {
  it("PATCH a customer, Gjort and its undo: 410", async () => {
    for (const res of [PATCH(), POST(), DELETE()]) {
      expect(res.status).toBe(410);
      expect(await res.json()).toEqual({ error: "gone" });
    }
  });
});
