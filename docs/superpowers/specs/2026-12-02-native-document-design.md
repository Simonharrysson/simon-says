# The protocol lives in Simon Says

Status: draft for Simon's approval, 2026-12-02.

## Why

Starting a meeting is stressful, and Google is the cause of most of the friction:

- connecting Google;
- the "Få åtkomst" flow and permissions;
- fragile index-based writing into the Doc;
- a Doc that drifts from the app.

The product should also fit as many people as possible, not only university associations. Many of them don't use Google.

## What changes

1. **The document is a Simon Says page.** The start-card preview, the live meeting page and the finished meeting page are one HTML document component. The layout is:
   - title, date, who was there;
   - the template's sections;
   - per item: facts, then **✓ decisions**, then ☐ tasks.

   While a meeting runs, it fills in live next to "Transkriberar". Nothing to open, nothing to connect.
2. **Editing in the app.** Click a line to edit it, add a line under an item, tick a task, set an owner or due date. Simon Says never rewrites a line a person edited. That's the same rule as for human-typed lines in the Doc today. Last write wins per line, and changes show live for everyone on the page. It's not a word processor: lines only.
3. **Templates by upload.**
   - **Upload:** an org uploads one old protocol (.docx, .pdf, .txt or .md) per template. It's stored in a private bucket, read once server-side, and turned into a template with the existing format-learning step.
   - **Built-ins:** two templates come with every org: **Standard** (the polished default) and **Tom** (near-blank, richly formatted).
   - **Choosing:** the template is chosen on the start card, with the last used one preselected. The preview shows exactly what it produces.
4. **Sharing.**
   - **Read-only link:** each meeting gets a revocable read-only link. It shows only the protocol, never the transcript.
   - **Download:** Word and PDF download stays.
5. **Google becomes optional.**
   - **"Spara i Google Docs"** makes a one-time copy at the end of a meeting, into the user's Drive. It's an org setting, off by default.
   - **Existing orgs and meetings:** meetings already written to Google keep their Docs. Orgs that use Google today get the setting turned on, so nothing disappears for them.
   - **No more live Doc sync** for new meetings.
6. **One kind of organisation.** No förening/företag split in the UI: one set of words ("organisation", "möte"). The DB `kind` column stays, unused by the UI. Privat stays separate.
7. **Goals are made by people.** Mål are created manually. Simon Says only suggests one after a meeting where someone explicitly called something a goal.
8. **Out of the default path:** årsmöte, stadgar and board formalities (justerare, "Att …" phrasing) become an optional "Styrelseprotokoll" template. Må-runda is already being removed.

## Build order

Separate PRs, each reviewed (with a security review where it touches access) and shipped one at a time. Migrations are additive.

| | PR | Notes |
|---|---|---|
| A | Document component + live page as the document + in-app line editing | Realtime on note_items. A human-edit lock per line. |
| B | Templates: upload one file per template, built-ins, picker on the start card | Private bucket. The raw file is deleted after learning (see question 1). Security review (file parsing). |
| C | Read-only share link | Security review (tokens, revocation, no transcript). |
| D | Google as an optional export; new meetings default to the Simon Says document | Existing Google orgs keep the setting on. |
| E | One org type in the UI | Copy and labels only. |
| F | Manual goals | Suggest only on an explicit "det här är ett mål". |

A notes eval runs before A and D ship, since the engine's input changes from Doc text to app edits.

## Risks

- **Collaboration:** people who co-edit the Doc during a meeting today lose rich editing and comments. Mitigation: line editing covers protocol use, and Google export remains.
- **Two people editing the same line:** last write wins, and the other person sees the change live.
- **Uploaded files contain real protocols:** private storage, server-only parsing, the raw file deleted after learning, never in prompts beyond the learning step.

## Questions for Simon

1. **Delete the uploaded file once the template is learned** (only the template is kept)? *Recommended: yes.*
2. **Orgs that use Google today:** keep "Spara i Google Docs" on for them, so nothing changes? *Recommended: yes.*
