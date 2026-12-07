import { describe, expect, it } from "vitest";
import { messages } from "@/lib/i18n/messages";
import { VOICE_CONSENT_VERSION } from "./consent";
import { currentConsent } from "./consent-text";
import { enrolOutcome, mayResend, offlineView, serverConsent, splitConsentLink, testFailure } from "./refusal";

const consent = { version: "2099-01-01.1", title: "Ny titel", text: "Ny text. <link>Läs mer</link>" };

describe("enrolOutcome: the server's answer to an enrolment", () => {
  it("saved", () => {
    expect(enrolOutcome(200, { ok: true })).toEqual({ kind: "ok" });
  });

  it("a changed consent: the server's version and text, never the page's own", () => {
    expect(enrolOutcome(400, { error: "consent", consent })).toEqual({ kind: "consent", consent });
  });

  it("a consent refusal without a complete text can't be agreed to here: a plain failure", () => {
    expect(enrolOutcome(400, { error: "consent" })).toEqual({ kind: "failed", failure: "failed" });
    expect(enrolOutcome(400, { error: "consent", consent: { ...consent, text: "" } })).toEqual({ kind: "failed", failure: "failed" });
    expect(enrolOutcome(400, { error: "consent", consent: { ...consent, version: 4 } })).toEqual({ kind: "failed", failure: "failed" });
  });

  it("every other refusal has its own reason", () => {
    expect(enrolOutcome(503, { error: "off" })).toEqual({ kind: "failed", failure: "off" });
    expect(enrolOutcome(415, { error: "bad_audio" })).toEqual({ kind: "failed", failure: "bad_audio" });
    expect(enrolOutcome(413, { error: "bad_audio" })).toEqual({ kind: "failed", failure: "bad_audio" });
    expect(enrolOutcome(422, { error: "short" })).toEqual({ kind: "failed", failure: "short" });
    expect(enrolOutcome(429, { error: "rate" })).toEqual({ kind: "failed", failure: "rate" });
    expect(enrolOutcome(500, { error: "failed" })).toEqual({ kind: "failed", failure: "failed" });
    expect(enrolOutcome(401, { error: "unauthenticated" })).toEqual({ kind: "failed", failure: "signed_out" });
    expect(enrolOutcome(403, { error: "forbidden" })).toEqual({ kind: "failed", failure: "failed" });
    // A non-JSON 500 (a crashed function) and no connection at all.
    expect(enrolOutcome(500, null)).toEqual({ kind: "failed", failure: "failed" });
    expect(enrolOutcome(null, null)).toEqual({ kind: "failed", failure: "offline" });
  });

  it("a 200 without ok is not a save", () => {
    expect(enrolOutcome(200, {})).toEqual({ kind: "failed", failure: "failed" });
  });
});

describe("testFailure: a Testa that gave no answer", () => {
  it("names the reason", () => {
    expect(testFailure(429, { error: "rate" })).toBe("rate");
    expect(testFailure(503, { error: "off" })).toBe("off");
    expect(testFailure(409, { error: "no_voice" })).toBe("no_voice");
    expect(testFailure(415, { error: "bad_audio" })).toBe("bad_audio");
    expect(testFailure(401, { error: "unauthenticated" })).toBe("signed_out");
    expect(testFailure(500, { error: "failed" })).toBe("failed");
    expect(testFailure(500, null)).toBe("failed");
    expect(testFailure(null, null)).toBe("offline");
  });
});

describe("serverConsent", () => {
  it("only a complete one", () => {
    expect(serverConsent({ consent })).toEqual(consent);
    expect(serverConsent({ consent: { ...consent, extra: 1 } })).toEqual(consent);
    expect(serverConsent(null)).toBeNull();
    expect(serverConsent({ consent: "x" })).toBeNull();
  });
});

describe("splitConsentLink", () => {
  it("cuts around the one link, never as HTML", () => {
    expect(splitConsentLink("Före <link>Läs mer</link> efter")).toEqual({ before: "Före ", link: "Läs mer", after: " efter" });
    expect(splitConsentLink("Bara text")).toEqual({ before: "Bara text", link: null, after: "" });
    expect(splitConsentLink("<b>x</b> <link>y")).toEqual({ before: "<b>x</b> y", link: null, after: "" });
  });
});

describe("currentConsent: what the server sends with a refusal", () => {
  it("the current version and the exact text of the person's language", () => {
    expect(currentConsent("sv")).toEqual({ version: VOICE_CONSENT_VERSION, title: messages.sv.account.voice.consentTitle, text: messages.sv.account.voice.consentText });
    expect(currentConsent("en").text).toBe(messages.en.account.voice.consentText);
    // No cookie, or a strange one: Swedish, as the page.
    expect(currentConsent(undefined).text).toBe(messages.sv.account.voice.consentText);
    expect(currentConsent("xx").title).toBe(messages.sv.account.voice.consentTitle);
  });
  it("the text has its link, so the page shows Läs mer", () => {
    expect(splitConsentLink(currentConsent("sv").text).link).not.toBeNull();
  });
});

describe("a reading held after a lost connection", () => {
  const built = "2026-12-07.3";
  const newer = "2026-12-07.4";

  it("sent with the page's own version: the page's view, its box, Skicka igen", () => {
    expect(offlineView(built, built)).toBe("failed");
  });

  it("sent with the server's newer version: the changed text stays, never the page's older one", () => {
    expect(offlineView(newer, built)).toBe("reconsent");
  });

  it("Skicka igen only with the box ticked: unticked after the failure, nothing is sent", () => {
    expect(mayResend(true, built, built)).toBe(true);
    expect(mayResend(false, built, built)).toBe(false);
  });

  it("never from the page's view for a reading agreed to another text", () => {
    expect(mayResend(true, newer, built)).toBe(false);
  });
});
