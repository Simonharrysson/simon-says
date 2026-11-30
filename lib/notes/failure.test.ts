import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { alarmText, classifyNotesError } from "./failure";

const apiError = (status: number, type: string, message: string) =>
  Anthropic.APIError.generate(status, { type: "error", error: { type, message } }, message, new Headers());

describe("why a notes write failed", () => {
  it("the account's spend limit (30 nov) is a usage limit", () => {
    const err = apiError(400, "invalid_request_error", "You have reached your specified API usage limits. You will regain access on 2026-12-01 at 00:00 UTC.");
    expect(classifyNotesError(err)).toBe("usage_limit");
  });

  it("a low credit balance and billing errors are usage limits too", () => {
    expect(classifyNotesError(apiError(400, "invalid_request_error", "Your credit balance is too low to access the Anthropic API."))).toBe("usage_limit");
    expect(classifyNotesError(apiError(402, "billing_error", "Payment required"))).toBe("usage_limit");
  });

  it("rate limits and overload are passing trouble, not a limit", () => {
    expect(classifyNotesError(apiError(429, "rate_limit_error", "Number of request tokens has exceeded your per-minute rate limit"))).toBe("overloaded");
    expect(classifyNotesError(apiError(529, "overloaded_error", "Overloaded"))).toBe("overloaded");
  });

  it("timeouts and lost connections are network; anything else is other", () => {
    expect(classifyNotesError(new Anthropic.APIConnectionTimeoutError())).toBe("network");
    expect(classifyNotesError(new Error("fetch failed"))).toBe("network");
    expect(classifyNotesError(apiError(400, "invalid_request_error", "messages: text content blocks must be non-empty"))).toBe("other");
    expect(classifyNotesError(new Error("Docs batchUpdate: 500"))).toBe("other");
    expect(classifyNotesError(undefined)).toBe("other");
    // A Google quota is not the AI's limit (and tick.ts only classifies the Claude call's own error).
    expect(classifyNotesError(new Error("Quota exceeded for quota metric 'Write requests' of service docs.googleapis.com"))).toBe("other");
  });

  it("the alarm names the cause and what to do, not a meeting id and 'see meeting_events'", () => {
    const limit = alarmText("usage_limit", 3, { id: "m-1" });
    expect(limit.subject).toContain("månadsgräns");
    expect(limit.text).toContain("Anthropic Console");
    expect(limit.text).toContain("m-1");
    expect(limit.text).not.toContain("Se meeting_events");
    const other = alarmText("other", 3, { id: "m-1" });
    expect(other.text).toContain("3 gånger i rad");
    expect(other.text).toContain("m-1");
  });
});
