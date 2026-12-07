# Simon Says — UI

The design system, page structure and live-meeting components. Swedish UI by default (English
optional, see "Language" below), English code.
Built with **shadcn/ui on Tailwind CSS v4**, styled in Simon Says' own Geist-based look (below).
Preview everything with fake data at **`/design`** (dev only; production needs `DESIGN_PREVIEW=1`).
Screenshots: `docs/ui/` (`<state>-<width>-<scheme>.png`, fake data, Next dev badge hidden) show the
earlier whiteboard design and are out of date since the Geist restyle. The design review and its
captures are in `docs/ui/review/`.

## Direction: Geist, Simon Says' own

The visual language follows Geist, Vercel's open design system: neutral greys, hairlines, small
radii, Geist Sans and Geist Mono, and colour only where it means status. It is a design language,
not a clone. Simon Says keeps its own name and logo, and uses no Vercel marks or assets. (Until
2026-11-26 the UI used a "whiteboard" design; the token names `--board`, `--rail`, `--ink` are
left over from it and now mean what the table below says.)

- **Light = white surfaces on a near-white page, dark = near-black surfaces on black**
  (follows `prefers-color-scheme`).
- **Colour is status only:** blue (links, focus, info, action items, "who is this"),
  **green** (decisions, success, consent given), **red** (live/recording, destructive, needs
  attention), **amber** (warnings that fix themselves, `Banner tone="warning"`). Everything else is grey.
  Red is kept for the hot state: if something is red, it is live or it needs you. Trash icons in
  lists are grey at rest (Button `variant="danger-ghost"`) and turn red only on hover/focus.
- **No status dots.** The words carry the status ("Transkriberar", "Pausat"); a tint on
  the badge or headline only supports them. Lists use en-dash markers, not discs. (The old `.magnet`
  dot was removed 2026-11-26.) Lists that need a marker use the `list-dash` utility. The mic level ring stays: it follows the live mic.
- **The logo** is the wordmark "Simon Says" set in Instrument Serif 400 (`next/font/google`,
  `--font-wordmark`, Tailwind `font-logo`). No mark, no dot. The landing and the Mac download page
  also set their headings in it (Simon's brief, 2026-12-07); the app itself stays Geist. Weight 400
  only, never faux-bolded (`font-normal [font-synthesis:none]`).
- **The Google Doc keeps its own look.** Wherever we draw the Doc (landing, edit demo, format
  preview) it is white paper in a system face, so people recognise "that's the Doc", not our UI.
- Refused on purpose: gradients, glass, cards-with-icons grids, eyebrow labels, heavy shadows.
  One exception: the landing's own header blurs what scrolls under it (92 % board, Simon's brief
  2026-11-28). The landing's demo Doc and mocks follow the page language (an example meeting, not a real Doc).

### Principles

1. **Calm in the room.** The live page sits on a table during a meeting. Few elements, big
   targets, nothing moves unless it means something (the listening ring).
2. **Honest state.** Notes flowing, paused, stale, Doc paused, reconnecting — always visible,
   always one sentence: what happened + what to do (often: nothing).
3. **Humans' words win.** Copy and UI never imply the service overwrites people.
4. **Destructive is deliberate.** Every delete/rotate/stop goes through a confirm dialog; deleting
   an org needs the typed name.
5. **The server decides.** The UI only offers what will succeed (e.g. no delete on live meetings),
   but every server-side error code still has a designed message.

## Tokens (`app/globals.css`)

The raw tokens below live on `:root` (dark values under `prefers-color-scheme: dark`, as before:
there is no theme toggle, and Tailwind's `dark:` variant follows the same media query). Tailwind
sees them through `@theme`, so every token is a utility: `bg-board`, `bg-surface`, `bg-sunk`,
`border-line`, `border-control`, `border-rail`, `text-ink` / `text-ink-2` / `text-ink-3`,
`text-on-ink`, `text-blue` / `bg-blue-wash` (same for green, red, amber), `text-on-red`,
`text-on-green`. Tailwind's default colour palette is switched off (`--color-*: initial`), so
`text-red-500` and friends don't exist: every colour goes through a token.

shadcn's role variables are mapped onto the same tokens, so shadcn components look like ours:

| shadcn | token | | shadcn | token |
|---|---|---|---|---|
| `--background` | `--board` | | `--muted` | `--surface-sunk` |
| `--foreground` | `--ink` | | `--muted-foreground` | `--ink-2` |
| `--card`, `--popover` | `--surface` | | `--accent` | `--surface-sunk` |
| `--primary` | `--ink` | | `--destructive` | `--red` |
| `--primary-foreground` | `--on-ink` | | `--border` | `--line` |
| `--secondary` | `--surface` | | `--input` | `--control-border` |
| `--ring` | `--focus` | | `--radius` | 8px |


| Token | Light | Dark | Use |
|---|---|---|---|
| `--board` | `#fafafa` | `#000000` | page background |
| `--surface` | `#ffffff` | `#0a0a0a` | cards, sheets, controls |
| `--surface-sunk` | `#f2f2f2` | `#1a1a1a` | hover, inset areas |
| `--rail` | `#c7c7c7` | `#454545` | decorative strong lines (timer track, dashed empty states) |
| `--control-border` | `#8a8a8a` | `#6e6e6e` | edges of inputs, selects, checkboxes, chips, bordered buttons |
| `--line` | `#ebebeb` | `#2e2e2e` | hairlines: card borders, row dividers |
| `--ink` / `--ink-2` / `--ink-3` | `#171717` / `#4d4d4d` / `#666666` | `#ededed` / `#bdbdbd` / `#a1a1a1` | text levels |
| `--on-ink` | `#ffffff` | `#0a0a0a` | text on the primary (ink) button |
| `--blue` (+`-wash`) | `#0068d6` / `#ebf5ff` | `#52a8ff` / `#0d1c30` | links, focus, info |
| `--green` (+`-wash`) | `#107d32` / `#ebfaef` | `#4cc26b` / `#0c2414` | success, decisions, consent |
| `--red` (+`-wash`) | `#cb2a2f` / `#ffebec` | `#ff6166` / `#2e1215` | live, danger, attention |
| `--amber` (+`-wash`) | `#a35200` / `#fff4e0` | `#f1a10d` / `#2b1f05` | warnings that fix themselves |
| `--focus` | `#0068d6` | `#52a8ff` | focus ring |

The status colours are the darker, text-safe shades of Geist's scales (Geist's bright
`#0070f3`-style fills are under 4.5:1 as text on white).

Contrast (WCAG, computed): every text token ≥ 4.5:1 on board, surface and sunk in both themes.
Lowest light: red on red-wash 4.69, green on sunk 4.69, blue on sunk 4.75; lowest dark: red on
red-wash 5.90. `--ink-3` 5.13 on sunk (light). White on the red button 5.37 (light); dark uses
`#1a0806` on red, 6.62. Primary button text 17.9 / 16.9. Control edges (`--control-border`, WCAG
1.4.11 ≥ 3:1): light 3.45 on surface, 3.31 on board, 3.08 on sunk; dark 3.88 on surface, 4.12
on board, 3.41 on sunk. Hairlines between rows and cards (`--line`) stay faint on purpose: they
are decorative, not control boundaries.

**Type.** Geist Sans for everything (`font-sans`); Geist Mono only for measurements: timer, timestamps, speaker
labels, invite link, ids. Both via `next/font/google` (`Geist`, `Geist_Mono`; versions pinned by
the pinned `next`; downloaded at build, served from our domain, no Google request from visitors).
Scale (Tailwind `text-*`, our own, without line heights so text keeps inheriting the body's 1.5):
`text-2xs` 12 (badges) · `text-xs` 13 · `text-sm` 14 · **`text-base` 16 body** · `text-lg` 18 ·
`text-xl` 24 · `text-2xl` 32 · `text-display` `clamp(36px → 56px)`. Note `text-xl`/`text-2xl`
are 24/32, not Tailwind's defaults. Headings 600,
tracking −0.025em (display −0.045em, section titles −0.035em), `text-wrap: balance`; body
−0.006em. Buttons, labels and row titles 500.

**Space** 4px base: Tailwind's spacing scale (`gap-2` = 8, `gap-6` = 24, `gap-8` = 32, `p-6` = 24).
Page width `max-w-page` (72rem) with `px-gutter` (`clamp(16px → 32px)`). **Radii** `rounded-md` 6
(controls, chips), `rounded-lg` 8 (cards, banners, dialogs), `rounded-full` only for badges and the
mic ring. Breakpoints are the old ones, written as `max-[52rem]:`, `max-[30rem]:` etc. (`max-md:` =
under 48rem).
**Controls** sm 32px, md 40px, lg 48px (lg stays big on purpose: Paus/Fortsätt on the live page);
on screens under 48rem every button and input is ≥ 44px. Primary = ink on light, white on dark
(`--ink` / `--on-ink`); secondary = surface with a `--control-border` outline; ghost = transparent.

**Depth.** Cards are flat: `shadow-panel` is a 1px `--line` ring (a box-shadow, so it adds no
size). Only floating things get a real shadow: `shadow-lift` (dialogs, popovers, menus) = ring +
a small soft drop. Dialog footers sit on `--board` behind a hairline.

**No double borders.** Inside a card, never a second full frame (border or ring): a box in a box
reads as clutter, and two lines whose edges touch read as one thick line. Group things inside a card
with a tint (`rounded-lg bg-sunk/60`) or with row hairlines (`border-t border-line`, none above the
first) and no outer frame; a list in a Panel takes `-mx-6` (its rows `px-6`) so the hairlines run
to the card's edge. Choice tiles on a card (radio/checkbox labels) are frameless too: a visible grey
fill (`tileClass`, about 1.2:1 against the card) and an inverted ink fill when chosen (`tileOnClass`,
`components/ui/tile.ts`); the consent box is a grey tile that fills green when ticked. Shared pieces that also stand alone on the board (alerts, `EmptyState`, Kom igång's lists)
drop their frame with the `in-card:` variant, which matches inside `data-slot="card"` (Card, Panel)
or an ad-hoc sheet marked `data-card`. Exceptions: controls (inputs, selects, buttons), a table's
grid, and faithful pictures of another product (`data-picture`, the invite e-mail; the Doc paper
floats on a soft drop instead of a ring). `e2e/specs/borders.spec.ts` audits the main pages at 1440
and 390 px and prints every offender with its text.

**Motion.** `ease-out` = `cubic-bezier(0.16,1,0.3,1)`; 120 ms hovers (`duration-120`), 200 ms
enters. Named animations in the theme: `animate-write` (landing lines), `animate-caret`,
`animate-plate-in`, `animate-notice-in`, `animate-scope-tick`, `animate-shimmer`.
One authored moment: the landing demo's notes **write themselves** line by line (clip-path
wipe). Elsewhere: listening ring on the mic, name plates dropping in.
`prefers-reduced-motion` turns all of it off (one global rule at the end of `globals.css`, plus
`motion-reduce:` on the mic ring); content is always visible without animation.

**App motion** (components/motion, values in lib/motion.ts; springs also as CSS `linear()`
tokens `--ease-spring` / `--ease-press`). Fast springs, never blocking a click:
- *Sliders*: the top rail's pill and the förening tabs' underline slide to the clicked item at
  once; a hover pill follows the mouse (mouse only). Server HTML keeps the plain `aria-current`
  look until measured.
- *Entrances*: on a client navigation, back/forward or a tab switch, the content that replaces
  the skeleton (cards `data-slot="card"`, alerts, `data-enter-item`) rises 14 px, fades in and
  comes into focus from a 4 px blur, 40 ms apart (WAAPI, `<Enter>` / `useEntrance`). A page load
  (hydration) never animates its first paint. Counts ("2 beslut · 5 uppgifter", "3 öppna
  uppgifter") count up once with them (`<CountUp>`, fixed-width digits; screen readers get the
  final text). Progress bars fill from empty on a client mount (`<ProgressFill>`, clip-path).
- *Lists*: rows open in and close out on height + opacity (`<Presence>` / `<PresenceLi>` under `<Lazy>`, motion
  `domMin` loaded after hydration); reorders slide (`useFlip`). A task done on /hem closes out
  2.5 s after "Klar" (rows that still ask for something stay); until motion's features have
  loaded, new rows mount visible. The page heading crossfades into
  the next page's (`page-title` view transition).
- *Press*: `press` (controls, 98 %) and `press-row` (rows, 99 %), on `scale`. *Lift*: clickable
  rows and cards rise 1 px onto `--shadow-lift` under a mouse (`lift`); static panels don't
  (no false click affordance).
- *Sections* (Konto): every card is a shadcn Collapsible, closed by default, its header saying the
  state in a few words ("4 av 6 på", "Kopplad"). Height on grid rows 0fr ↔ 1fr with the press
  spring; content stays mounted and is `visibility: hidden` while closed. Remembered per account
  in localStorage (try/catch), opened by `#id` or a server result, applied before the first paint
  by an inline script (no shift after hydration). `components/views/AccountSection.tsx`.
- *Copy*: `CopyCode`, a tinted code field (never framed inside a card) whose "Kopiera" turns into
  "Kopierad ✓" with the tick drawing itself.
- *Focus*: a task row that closes hands focus to the next row's checkbox (or the heading).
Under reduced motion every one of these is instant (motion's transitions get duration 0).

**Browser surfaces.** Themed selection, focus ring (2px blue, offset 2; inputs get a 2px blue
ring outside a 1px gap), caret, scrollbars.

## Voice (Swedish copy)

Short, warm, concrete; "du/ni"; no jargon ("transkriberas", not "processas"). Buttons name the
action ("Starta mötet", "Radera mötet", "Skapa ny länk"). Errors say what happened and what to
do ("Mikrofonen är blockerad — klicka på hänglåset… välj Tillåt"). Reassure when nothing is
needed ("Vi försöker igen automatiskt, du behöver inte göra något"). Always say the Google Doc
stays in Drive when deleting.

## Language (sv default, en optional)

Todo #10: the web app is Swedish by default and can be switched to English. Built on **next-intl
4.15.1** (pinned), cookie-based, **no URL prefixes** (routes are unchanged).

- **Catalogs:** `lib/i18n/messages/{sv,en}/<area>.json`, registered in `lib/i18n/messages/index.ts`.
  Swedish is the source of truth (the copy as it always was); English must have the same keys,
  placeholders and rich-text tags (`lib/i18n/messages.test.ts`, also checks every message parses as
  ICU). ICU plurals: `{count, plural, one {# möte} other {# möten}}`; links/emphasis via `t.rich`
  tags (`<link>…</link>`, `<strong>…</strong>`).
- **Using them:** components (server or client, also the views `/design` renders) call
  `useTranslations("area")`; async server pages/actions use `getTranslations` / `getLocale` from
  `next-intl/server`; route handlers use `apiT(request)` (`lib/i18n/api.ts`, reads the cookie from
  the Request so tests calling handlers directly get Swedish); pure lib code and e-mails use
  `translator(locale)` (`lib/i18n/translator.ts`). Messages lib code returns in Swedish
  (`lib/meetings/start.ts`, `lib/formats/stadgar-file.ts`) are translated at the route boundary by
  `localizeMessage` (looked up by their Swedish text; a test keeps them in the catalog).
- **Choosing:** Konto → "Språk / Language" (Svenska / English) saves the account's choice
  (`user_settings.locale`, migration 0043, `set_my_locale`) and the `lang` cookie. Signed-out pages
  have "English / Svenska" in the footer (`/sprak?till=en&tillbaka=…`, same-origin paths only; also
  saves the account's choice when signed in). Sign-in copies the saved choice into the cookie; an
  English choice made while signed out becomes the account's if it has none. `<html lang>` follows
  the cookie. Reading it in the root layout makes every route render per request; the status page
  caches its numbers instead (`unstable_cache`, 60 s).
- **Dates and numbers:** sv-SE / en-GB (24-hour clock in both), Europe/Stockholm; `lib/format.ts`
  and friends take a `locale`.
- **E-mails** (invite, meeting summary) use the recipient's saved language: the account's
  `user_settings`, or for an address the confirmed account that signs in with it
  (`locale_for_email`); Swedish otherwise. The invite form's preview shows the Swedish mail.
- **Not translated, on purpose:** everything written into Google Docs (meeting notes, agenda Docs,
  headings, agenda items such as "Godkänn dagordning", "Från förra veckan", task lines,
  speaker labels "Talare 1") follows the förening's meeting language, which is Swedish for now; the
  Claude prompts; stored labels ("Dokument 1, möte 2 av 3"); the
  `/design` gallery's chrome and fake data; role names people type.
- **Lint-ish guard:** `lib/i18n/no-swedish-literals.test.ts` fails on å/ä/ö in string literals or
  JSX text in `components/**` and `app/**` (comments ignored; `components/design/` allowed).

**Glossary (sv → en).** organisation → organisation · Organisationer → Organisations · medlemmar → members · grupp → group · Konto → Account ·
Veckomöte → Weekly meeting · Styrelsemöte → Board meeting · Styrelseprotokoll → Board meeting notes ·
Årsmöte → Annual meeting · namnrunda → name round · protokoll → meeting notes (never "minutes") ·
dagordning → agenda · mötesmapp → meeting folder · stadgar → statutes · personlista → people list ·
Kom igång → Get started · Översikt → Overview · Förbered möte → Prepare meeting · Pausa/Fortsätt →
Pause/Resume · Avsluta mötet → End the meeting · Integritet → Privacy · mejl → e-mail.
Voice in English: the same as Swedish (short, warm, concrete, "you"), British spelling.

## Components (`components/ui/`)

Two kinds of files live here:

- **shadcn primitives**, lowercase (`button.tsx`, `badge.tsx`, `input.tsx`, `label.tsx`,
  `native-select.tsx`, `checkbox.tsx`, `switch.tsx`, `card.tsx`, `alert.tsx`, `dialog.tsx`, `dropdown-menu.tsx`, `skeleton.tsx`, `accordion.tsx` (the landing's FAQ)).
  They came from `npx shadcn add` (style `radix-nova`, Radix underneath) and were then restyled
  to the tokens. They are our code now: edit them, don't re-add them over the top.
- **App components**, PascalCase, built on the primitives and keeping their old APIs.

| Component | Built on | Notes |
|---|---|---|
| `Button`, `ButtonLink` (`button.tsx`) | shadcn Button | `variant`: primary · secondary · ghost · danger · danger-quiet · danger-ghost (list trash icons); shadcn's `default`/`outline`/`destructive`/`link` are aliases. `size` sm/md/lg; `loading` (spinner, aria-busy, disabled); `icon`; `iconOnly` (label visually hidden + title); `block`; `asChild`. `buttonVariants()` styles a plain `<a>`. |
| `SubmitButton` | Button | `useFormStatus` → loading while its form's server action runs; `pendingLabel`. |
| `Field`, `Check` (`Field.tsx`) | Label, Input, Checkbox | label/hint/error wired with `aria-describedby` / `aria-invalid`; `Check` = Radix checkbox with title + explanation (`checked` + `onCheckedChange`, or `name` + `defaultChecked` in a form: it posts `on` like a native checkbox). |
| `Switch` (`switch.tsx`) | Radix Switch | On/off that takes effect at once (no Save button), 40×24, ink when on. Put it in a row whose label is the target (≥ 44px). For choices saved with a form, use `Check`. |
| `NativeSelect` | shadcn NativeSelect | a real `<select>` drawn like an Input with a chevron (forms, `defaultValue`, keyboard and phone pickers unchanged). |
| `Banner` | shadcn Alert | `tone` info/success/warning/danger/neutral, `title`, `action`, `loud` (the stopped live meeting); role alert for warning/danger, status otherwise (`live={false}` for static). |
| `Badge` (`badge.tsx`) | shadcn Badge | label (pill), tinted by `tone`: neutral/live (red)/alert (static red, "needs you")/success/info. |
| `Panel` | shadcn Card | sheet with title/actions; `flush` for edge-to-edge lists (`panelIntroClass`, `panelPadClass`, `panelFootClass` for the padded bits). |
| `ListRow` | — | leading · title/meta · actions; `href` makes the row a link (`group/row` for hover effects). Use inside a `<ul>`. `rowClass` & co. for hand-built rows. |
| `ConfirmAction` | shadcn Dialog | trigger + Radix dialog (focus trap, Esc, backdrop click, focus back to the trigger). Posts `hidden` fields to a server action unchanged; `requireText` for typed confirmation. |
| `EmptyState`, `CopyField`, `PageHeader`, `SiteHeader` (+ `navLinkClass`), `SiteFooter`, `Wordmark` | — | page chrome. |
| `Skeleton` | shadcn Skeleton | the grey shimmer in `app/(app)/loading.tsx`. |
| `icons.tsx` | — | the authored 24px icon set (1.75 stroke) and Google's G. shadcn's lucide imports are swapped for these; `lucide-react` is not installed. |

Not added (nothing uses them yet): shadcn `textarea`, `tooltip`, `separator`, `alert-dialog`
(every confirm is a `Dialog`, because an alert dialog can't be closed from the backdrop). Icon-only
buttons keep `title` + a visually hidden label instead of a tooltip.

### Styling rules

- Utilities in `className`, merged with `cn()` from `lib/utils.ts` (clsx + tailwind-merge, taught
  our theme keys so `text-2xs`, `shadow-panel`, `max-w-page`, `px-gutter` merge correctly).
- No new stylesheets: tokens and the base layer only in `globals.css`. Repeated class lists become
  exported constants next to their component (`hintClass`, `rowClass`, `navLinkClass`,
  `docPaperClass` in `components/views/doc-paper.ts` for the Google-Doc paper).
- Colour only through tokens; status colours only for status; no dots.
- Focus: the base layer gives every focusable element the 2px blue ring (offset 2); inputs use a
  2px ring outside a 1px gap instead. Don't add shadcn's `ring-ring/50` styles.

### Adding a shadcn component

1. `npx shadcn@latest add <name>` (it reads `components.json`; if a lowercase file would collide
   with a PascalCase one on macOS, add it under a temporary name first).
2. In the new file: import `cn` from `@/lib/utils` (not the `cn` npm package), swap lucide icons for `icons.tsx`,
   drop `dark:` classes (our tokens already switch), replace shadcn's colours/radii/rings with ours
   (`bg-surface`, `border-control`, `rounded-md`, `shadow-lift`…), remove the `size-*` defaults that
   don't match 40/32/48px controls.
3. Pin any new dependency to an exact version in `package.json`.
4. Show it on `/design?vy=primitives` and check light and dark.

**Förening tabs.** The förening page has three tabs: "Möten", "Översikt" (`?flik=oversikt`) and,
for admins only, "Inställningar" (`?flik=installningar`; anyone else gets Möten there). They are
server links in a `nav` with `aria-current` (`OrgDetailView` `tabs` prop, `lib/orgs/tabs.ts`), not
ARIA `role="tab"`: each tab is its own page view, shareable and reloadable, with no client panels
or arrow-key handling to fake. `/orgs/<id>/installningar` redirects to the tab (a plain path for
sign-in `next` and "Koppla kalender"'s return); a server action's `?fel=`/`?klart=` code that
belongs to a setting (`isSettingsCode`) opens Inställningar, at the section it is about
(`settingsSection`); old `#installningar`-style links (summary e-mails) are forwarded client-side to
their section (`SettingsHashRedirect`, `HASH_SECTIONS`).

- **Möten**: Starta möte (or the running meeting) and the meeting list. Members also get a side
  column: Personer (add/rename names), the invite link and "Lämna föreningen".
- **Översikt**: `OverviewView`: only "Mål" (propose → approve, "Skriv egna mål", "Läs in gamla
  protokoll" with its import progress), full width, under a line on what the goals build on.
  Open tasks, decisions, recurring topics and attendance were removed as not helping the förening;
  the data helpers in `lib/dashboard` stay for the goals proposal and Förbered möte.
- **Inställningar** (admins, `components/settings/`): every setting of the förening lives in
  exactly one of five sections, picked in a sub-nav (a sidebar from 1024 px, chips below;
  `?flik=installningar&del=<foreningen|styrelsen|moten|efter-motet|radera>`, `SettingsSections`).
  A click shows the section at once (all five are server-rendered and kept in `<Activity>`) and
  pushes `?del=`; coming back to the tab keeps the last section.
  - **Föreningen**: name, logo and Om oss with its links (`OrgDetailsForm`: one Spara for the
    text; the logo saves on upload), and "Visa namnet på statussidan".
  - **Styrelsen och medlemmar**: ONE list (`OrgBoard` → `BoardStep`): name, role, e-mail and
    account status; a person with an e-mail and no invite yet gets "Skicka inbjudan" on their
    row; each account row has the admin handover controls (make/remove admin, step down, remove,
    leave; the last admin is told to hand over first). Under the list, folded: "Bjud in via mejl"
    (several addresses, the mail's preview, every invite sent) and "Dela länk" (the link and
    "Skapa ny länk").
  - **Möten**: Mötesformat (`FormatCard`: switch, adjust, learn, the stadgar's årsmöte), the
    meeting folder (`MeetingFolderSetting`), "Under mötet" (share the transcript, require
    Vem/När/Klart när), Röster (`VoicesSetting`) and, last because Google's answer streams in,
    the meetings' calendar.
  - **Efter mötet**: the summary e-mail (`SummarySettingsForm`).
  - **Radera**: delete the förening.

  One save model: switches, choices and uploads save on change and say "Sparat" quietly, only
  after the save is confirmed (`useSavedValue` / `SaveState`, a line that keeps its place): one
  save at a time, the latest waiting change next, a failure rolls back and says why. Those saves
  return results (`setOrgFlagAction` writes one column, `saveSummaryAction`,
  `saveOrgCalendarResult`; app/(app)/orgs/settings-actions.ts). Only text has a Spara button (the
  name and Om oss, the calendar's title filter). Back to the tab's entry without `del` shows the
  default section. Once Kom igång is hidden or done, Föreningen offers "Visa Kom igång igen".

**Meeting list.** Each row: the meeting's title as the main line (`lib/meetings/title.ts`: the
calendar event's title, else the title the final notes pass gave (meetings.title, 0048), else the
agenda's first two topics, "Ekonomi och spelkväll"), the date small under it with the duration and
"3 beslut · 5 uppgifter" (`lib/meetings/list.ts`; nothing when both are 0); an old meeting without
any of them shows its date as the main line. Status badges only when not done. Newest first, five
shown, the rest under "Visa fler (n)"; finished Testmöten (labelled "Testmöte") fold under "Visa
testmöten (n)" (native `details`), while a running or resumable one stays in the list.

Gallery: `org-admin` (Möten: titles, Visa fler, testmöten), `org-settings` and
`org-settings-styrelsen|moten|efter|radera` (Inställningar's sections),
`org-member` (a member's two tabs), `org-overview`, `org-overview-goals`, `org-overview-empty`,
`org-overview-history`, `org-overview-history-only`.

Pages are split: a thin server page (auth, data, `?fel=` mapping, actions) renders a
presentational view in `components/views/` (`LandingView`, `LoginView`, `OrgsView`,
`OrgDetailView`, `JoinView`, `AccountView`, `StatusView`). All `?fel=`/`?klart=` codes map in
`lib/ui/messages.ts`.

Mejlval (`EmailPrefsForm`, categories in `lib/email/categories.ts`): one `Switch` per kind of mail
plus "Inga mejl alls", each saved on change with "Sparat" (`role="status"`); a failed save puts
the switch back and says so. "Inga mejl alls" greys the categories out but keeps their values.
Shown under Konto (`AccountView`) and on `/mejl` (`MailPrefsView`, the signed link in every mail,
no login; opening it changes nothing). Gallery: `account`, `account-mail-off`,
`account-mail-error`, `account-mail-save-fails`, `mail-link`, `mail-link-invalid`.

Touch targets: every control is ≥ 44px on screens under 48rem (`max-md:min-h-11`; Button does it).
Term: one set of words for every organisation (PR E, spec 2026-12-02 §6): **organisation/organisationen/organisationer**,
**möte**, **medlemmar** (people with an account; the name list stays **Personer**) and **grupp** in the tree. Never
förening/företag in copy, whatever `orgs.kind` says (the column stays; routes and codes keep `org`). Where behaviour
still differs by kind, name the feature, not the kind. No customer UI (Kunder): its data stays, nothing shows it.

## Live meeting components (`components/live/`)

Plain props and callbacks; no fetching. Task 7 owns the state machine (LiveStream, heartbeat,
wake lock) and maps it onto these. Types in `components/live/types.ts`.

**Full-screen focus mode.** The live route must sit **outside** the `(app)` layout: no app header,
no footer. `LiveMeeting` renders its own "← {förening}" back link (same on consent, resume and
live), which asks "Mötet pågår — lämna sidan?"
while the meeting runs (Task 7 should also add a `beforeunload` guard).

**One status.** `liveStatus()` in `lib/ui/live-status.ts` (tested) turns
`{phase, connection, docPaused, staleMinutes, minutesLeft}` into the headline (label + tone),
mic ring on/off, partial-strip mode, Doc card health, whether Paus is offered, and the ordered
banner list. Every live component reads from it, so the page can't contradict itself:

| Situation | Headline | Ring | Partial strip | Banner |
|---|---|---|---|---|
| live / name round | Transkriberar (red) | on | live words | — |
| connection down | Ansluter igen… (grey) | off | last words, grey, "(senaste vi hörde)" | Ljudet väntar i webbläsaren (ink) |
| paused | ❚❚ Pausat — inget ljud skickas; bar tinted | off | "Pausat. Inget ljud skickas." | — |
| error | Stannat — behöver dig (red); bar outlined red; Paus hidden | off | "Inget ljud skickas just nu." | loud red, Försök igen |
| ending | Avslutar… | off | — | — |

Banner priority: error > Doc paused > time limit > connection. Every red banner (user must act)
is always visible; the self-fixing connection banner ("Ljudet väntar i webbläsaren") shows alone,
or behind "Visa 1 varning till ▾" when something red is already on screen. Stale notes are not a banner: the Doc card shows them (green "Uppdaterat för
2 min sedan" · grey "Senast uppdaterat 19:38 · vi försöker igen automatiskt" · red "Pausat — logga in igen").

**`LiveMeeting`** — the whole page; renders the right layout for `phase`:
`consent | starting | name-round | live | paused | ending | ended | resume | error`.

| Prop | Type | Meaning |
|---|---|---|
| `phase` | `LivePhase` | see above |
| `orgName`, `orgHref`, `title` | string | header + back link; title = Doc title |
| `shareTranscript` | boolean | consent copy mentions the transcript tab or not |
| `startedAt` | ISO? | resume copy |
| `elapsedMs` | number | timer (caller ticks it) and ended duration |
| `docUrl`, `lastUpdatedAt` | string \| null | Doc link + last write time |
| `updatedMinutesAgo` | number \| null | minutes since that write (caller ticks it) → "Uppdaterat för 2 min sedan" |
| `partialText`, `partialSpeaker` | string | live partials (display only); at most two lines, newest words always visible |
| `connection` | `ok \| reconnecting \| offline` | "Ansluter igen…" banner |
| `docPaused` | boolean | "Dokumentet pausat — logga in igen" + button |
| `staleMinutes` | number \| null | "Anteckningarna har inte uppdaterats på N min" (pass when > 3) |
| `minutesLeft` | number \| null | 3 h 45 warning (pass from 3 h 45; auto-stop is the server's `stop`) |
| `speakers`, `people` | `Speaker[]`, `PersonOption[]` | speaker list + one-tap names |
| `nameRound` | `NameRoundEntry[]` | names heard during the name round |
| `startError` | `mic-denied \| mic-missing \| start-failed \| limit \| null` | consent-step error |
| `micLevel`, `onMicCheck`, `onMicCheckStop` | number 0–1 \| null, () => void, () => void | consent mic check: started by the consent tick (a gesture; `capture.ts` must open the mic from one), stopped on untick; the 5-bar meter "Hör dig" (or **Testa mikrofonen**) sits under Inställningar för mötet |
| `busy`, `autoStopped` | boolean | request in flight; ended by the 4 h limit |
| callbacks | `onStart, onPause, onResume, onStop, onReLogin, onAssignSpeaker(key, choice), onNameRoundDone, onNameRoundSkip?, onResumeMeeting, onEndUnfinished?, onRetry, onLeave?` | `onLeave` defaults to navigating to `orgHref` |

Building blocks (usable on their own):

- `ConsentStep {orgName, shareTranscript, onStart, starting?, error?, micLevel?, onMicCheck?, onMicCheckStop?, agenda?, agendaConfirmed?, agendaDoc?, onNewDocInstead?, settingsOpen?}` —
  the one-screen start (ten people are waiting): förening + "Innan ni börjar", then `agenda` (the
  `AgendaStep`'s one line with **Byt**, or Privat's `ContextPicker` + its privacy line), errors, one
  consent checkbox "Alla i rummet vet att mötet transkriberas och kan be om paus", big **Starta
  mötet**. Start is disabled until the tick and a confirmed agenda choice. Ticking starts the mic
  check; only a problem shows (the mic error banner, or after 8 s of silence a quiet "Mikrofonen
  hör inget än" line, never blocking). Everything else is a closed `<details>` **Inställningar
  för mötet**: the mic meter / Testa mikrofonen and a nested `<details>` "Så fungerar det" (laptop, Doc fact, Paus,
  locket). `agendaDoc` switches the Doc fact to "skrivs i den valda dagordningen";
  `onNewDocInstead` puts "Skapa nytt dokument i stället" in the error banner (the controller
  passes it for `agenda_*` errors).
- `MeetingControls {status: live|paused|ending, onPause, onResume, onStop, busy?, canPause?}` —
  big Paus; Avsluta asks once (dialog) before `onStop`; `canPause={false}` leaves only Avsluta.
- `MeetingTimer {elapsedMs, paused?, limitMs = 4 h, size?}` — mm:ss / h:mm:ss + allowance rail (red in the last 15 min).
- `PartialStrip {text, speaker?, mode: live|last-heard|paused|silent}` — quiet: body size, grey, below the Doc card.
- `DocLink {url, title, lastUpdatedAt?, updatedMinutesAgo?, health: ok|stale|paused, pending?}`
- `LiveBanners {banners, connection, minutesLeft?, onReLogin?, onRetry?}` — `banners` from `liveStatus()`.
- `NameRound {entries, onDone, onSkip?}` — "Säg ”Jag heter …” en i taget"; unsure names show "Sara?" in blue.
  During the name round the speaker list is hidden (one list, one way to confirm).
- `SpeakerList {speakers, people, onAssign}` — "Talare 2 / Anna"; needs-confirm shows "Anna?" (blue) +
  Stämmer inline; unknown shows "Vem är detta?" (blue) + Välj, which opens the name chips and
  "Någon annan". Pickers are closed by default. Speakers are keyed by `(elSessionId, speakerLabel)`
  since labels restart on a new ElevenLabs session.
- `TasksPanel {tasks}` — "Uppgifter" under the speaker list (concrete tasks, 0049): each task with Vem /
  När / Klart när ("saknas" in grey italics when missing). A task that lacks something shows one calm
  question ("Vem ansvarar och när ska det vara klart?" or "Hur vet ni att det är klart?") and "Fråga nu",
  which makes the question big (blue wash) until "Klar". A badge counts what is left to ask; no dots.
- `EndTasksDialog {open, tasks, owners?, setAsking?, onConfirm}` — Avsluta when the förening asks for Vem,
  När and Klart när and tasks lack something. A gentle offer, never a gate: each task can be completed
  inline (only its missing fields; Enter saves, or names and focuses what is still empty; Vem and När
  suggest via a datalist, never prefilled; typed answers survive Esc / Fortsätt mötet) or
  "Lämna som det är"; "Avsluta ändå" ends at once (it says "Avsluta mötet" once all are handled), typed
  but unsaved fields included; "Fortsätt mötet" is first and focused. No counters or pressure copy.
  Admins (`setAsking`) get a small "Fråga inte igen i den här föreningen" link that turns the setting
  off, replaced by "Vi frågar inte igen …" with **Ångra** (inside the modal; focus moves to Ångra, and
  the message alone is a live region). A line a person edited in
  the Doc can only be left as it is. Counts only are logged (meeting_events `end_tasks`, `task_setting`). Only the live page's Avsluta asks: the org page's
  end, the resume screen's end and the automatic ends never do.
- `ResumeMeeting {startedAt, orgName, onResume, onEnd?, resuming?}` — "Fortsätt mötet"; "Avsluta mötet" asks first.
- `LiveDialog` — the shared confirm dialog, a shadcn Dialog opened through a `LiveDialogHandle` ref
  (`showModal()` / `close()`) (safe choice first and focused; `stayVariant="primary"`
  in the leave dialog, where leaving is the risky choice).

Weight order on the live page: Paus/Fortsätt (lg) is the strongest control; Stämmer and Välj are
outlined secondary. The timer's allowance rail has a `--rail` track and an ink fill, as wide as
the digits.
- `MeetingEnded {docUrl, durationSeconds, finalizing?, orgHref, autoStopped?}`

## Org page hooks for Task 7

`OrgDetailView` takes `startMeetingHref?` and `liveMeetingHref?: (id) => string`. With the latter,
any member may continue the running meeting: it gets "Till mötet" in the list and the header action becomes
"Fortsätt mötet"; meetings abandoned < 2 h ago get "Fortsätt mötet" in the list. Admins and the starter also get
a ghost "Avsluta mötet" (`ConfirmAction`, `actions.endMeeting`) on a live row. A live meeting nobody is connected
to ends by itself after a grace period (`lib/meetings/presence.ts`), like Meet.
`startMeeting?: ReactNode` is the "Starta möte" panel (the page passes `StartMeetingForm`), no explanatory
text: when an agenda is prepared, one quiet row "Nästa möte  Veckomöte · tis 1 dec 18.00  Dagordning ↗  Ändra";
then **Starta möte** (primary, mic; the live page's consent step `/meetings/ny/<orgId>`) and **Förbered möte**
(secondary); service admins get a small ghost **Testmöte ▾** menu on the right (items "Utan dagordning" /
"Med dagordning", each with a one-line hint; the trigger spins "Startar testmöte …"). Phone: the buttons
stack full width, the menu under them. While a meeting is live/ending the panel is replaced by an info
banner with the Doc link. `/design`: `org-start`, `org-prepared`.

Members panel (final fix wave A2): each member's email with "admin" / "du". Admins get a ghost "Ta bort" per other
member, everyone a ghost "Lämna" on their own row; both open a `ConfirmAction` dialog whose copy says that the Doc access
Simon Says gave is removed (the reconcile pass, queued durably by 0077) (and, for Ta bort, that the invite link still works until a new one is made).
Admin handover (todo #8, migration 0031): admins also get "Gör till admin" on members and "Ta bort som admin" on
other admins, and "Sluta vara admin" on their own row while another admin exists; each opens a `ConfirmAction`
with a primary (not red) confirm. The last admin's own row shows "Gör någon annan till admin först för att kunna
lämna." instead of Lämna. The DB refuses demoting or removing the last admin on every path (`last_admin`); the
notices say "Gör någon annan till admin först". Actions wrap under the email at phone width. `/design`:
`org-admin` (last admin), `org-admins` (two admins).

## The live page (Task 7)

Routes outside the `(app)` layout: `/meetings/ny/<orgId>` (consent step; Start asks for the mic from the click,
then `POST /api/meetings` creates the Doc, the address becomes `/meetings/<id>` without a reload) and
`/meetings/<id>` (any member; live or abandoned < 2 h → "Fortsätt mötet", or "Ta över här" while another tab
records it, which `POST /resume`s and starts
the mic from that click; ending → polls until done; done → ended). `LiveMeetingController` maps `LiveStream`
(`lib/audio/stream.ts`) onto `LiveMeeting`; heartbeat answers feed `minutesLeft`, `docPaused` and
`lastTickOkAt`. "Logga in igen" opens `/login?next=/inloggad` in a new tab: that page says "close this tab"
and pings the meeting tab (BroadcastChannel), so the sign-in never opens a second meeting tab (U8).

Final fix wave: the first connection says "Ansluter…" (no banner); a paused meeting never shows the "Ljudet väntar"
banner. The mic ring follows the real level (still when the mic hears nothing; opacity only with reduced motion), and
2 min below the heard level shows "Hör inget ljud sedan 2 min". A stopped page (`error`) retries by itself every 30 s,
says "efter tre försök" only after three token failures, says "Starta ett nytt möte" (no Försök igen) when the
meeting has used all its sessions, and puts "⚠ Stannat – Simon Says" in the tab title. After Avsluta, lines still
unsent show "N rader väntar på nätet – stäng inte fliken"; a failed `/end` shows "Försök igen" instead of leaving
the page. Automatic stops and the time banner name the limit (4 h, the förening's month, the service's day,
the transcription service's quota). "N medlemmar fick inte åtkomst – dela dokumentet manuellt" when sharing failed.
Sessions last at most an hour (Ruling 39): at the rollover new voices appear as "Vem är detta?" in the list; the
name round never reopens.

## Agenda step and the Google Picker (meeting formats A11)

The consent step says which Doc the meeting runs in, as one line. `AgendaStep` (`components/live/AgendaStep.tsx`)
is the container: it reads `GET /api/orgs/<id>/agenda-candidates` (the förening's meeting folder,
read with the starter's own Google grant; Docs already used by a meeting are left out), opens the
Google Picker (`usePicker()` in `components/google/Picker.tsx`, token from
`POST /api/google/picker-token`) and reports an `AgendaChoice` through `onChange`.
`AgendaStepView` is the presentational part (no fetching), used by `/design`.

The line ("Mötet") never waits: a **new Doc is chosen from the start** ("Nytt dokument i
mötesmappen, format <X>" once the candidates say the folder is reachable, else "Nytt dokument i
formatet <X>"), with a quiet "Letar efter dagordning…" under it while the candidates load (15 s
timeout). Started from a calendar event, "Från kalendern: <titel>" stands above it. Results update
the line in place:

| Found | Line | Under it (one tap) |
|---|---|---|
| today's prepared agenda, editable by this starter (`autoPickPrepared`, Swedish date) | "Dagordning: <namn>" + "Förberedd för …" — picked by itself (no focus move); never over a user's choice or after "Skapa nytt dokument i stället" | — |
| an upcoming prepared agenda, or one made with another account | new Doc | "Starta med dagordningen från <dag>" · **Använd** (or **Öppna i Google-väljaren** + why) |
| suggestion | new Doc | "Förslag: <Doc-namn>" · **Använd** (a guess is never used on its own) |
| folder not reachable (folder set, this starter's grant has never opened it) | new Doc | explanation naming the folder (`orgs.meeting_folder_name`, 0030) · **Använd mötesmappen** (folder Picker → `POST /api/orgs/<id>/meeting-folder` with `grantOnly: true`, so the start screen never changes the folder → reload) |
| none / read failed | new Doc | the polite problem line, if any |

**Byt** (ghost, `aria-expanded`, name "Byt dokument eller format") opens an inline panel (not a
modal: the Google Picker opens over it): Välj dagordning / Välj annan (Picker), Skapa nytt
dokument, "Google-väljaren är inte inställd än." when off, "Lägg transkriptet i dokumentet?" (an
agenda Doc and a förening that shares transcripts; default off), "Mål att ta upp" (a new Doc in a
format), and the "Format" `<select>` (default first, marked "(förvalt)", with a one-line hint;
hidden for a prepared agenda, which runs in its own format). A choice folds the panel and moves
focus to the line. The default format sends nothing, another standard format sends `formatKind`,
a learned version `formatProfileId`. Picker and request problems show as one polite line
(`aria-live`). Doc names are the förening's text: shown in the UI, never logged. A failed start
with an `agenda_*` code shows the server's Swedish message with "Skapa nytt dokument i stället",
which remounts the step on a new Doc (no auto-pick) and keeps the format override. The doc Picker
shows the meeting folder first (when set) and all Docs as a second view. With the Picker off
(`GOOGLE_PICKER_API_KEY`/`GOOGLE_PROJECT_NUMBER` unset) the same line shows; only a prepared
agenda can be offered or picked.

`FormatCard` (the "Mötesformat" card) leads with the state: the format's name, one grey line
("Anpassat 2026-11-02 · mötesmapp: Verksamhetsår 2026-2027"; "mötesmapp vald" for a folder picked
before 0030, whose name was not stored; "Ingen mötesmapp vald"), and, when the stadgar add
items, a collapsed `<details>` "Stadgarna kräver N punkter". Members see only that. Admins get one
**Ändra** menu (`dropdown-menu.tsx`; each item has a one-line hint): Byt format (opens the
`<select>` + Byt / Avbryt in the card), Anpassa format, Lär Simon Says ert format, Lägg in punkter
från stadgarna, Välj/Byt mötesmapp (folder Picker → `POST /api/orgs/<id>/meeting-folder`; the
result is a polite line under the state). With the Picker off, learning is a disabled item, the
stadgar and folder items are hidden, and the menu says "Google-väljaren är inte inställd än.".
One change is open at a time; its progress, error (Försök igen / Avbryt) or editor shows in the
card, and focus returns to Ändra when it closes. Flow state lives in `useFormatFlow`
(`FormatEditor.tsx`) and `useMeetingFolderPicker`.
`/design`: `format-card-admin`, `format-card-full`, `format-card-picker-off`, `format-card-member`,
`live-consent`, `live-consent-settings`, `live-consent-silent`, `live-mic-denied`, `live-agenda-loading`,
`live-agenda-today`, `live-agenda-calendar`, `live-agenda-suggestion`, `live-agenda-none` (Byt open),
`live-agenda-folder`, `live-agenda-off`, `live-agenda-new-goals`.

### Learning a format (B2)

`FormatCard`, admins with the Picker on: **Lär Simon Says ert format** (`useFormatFlow` in
`components/views/FormatEditor.tsx`) opens the Picker in `docs-multi` mode for a template or 1–5
old minutes. More than five gives "Välj högst 5 dokument." Next comes "Simon Says läser strukturen …"
(`POST /api/orgs/<id>/formats/propose`), then `FormatEditor`. With the Picker off, the button is
disabled and shows "Google-väljaren är inte inställd än."

`FormatEditor` shows:
- Claude's explanation;
- the quality note, as a neutral banner titled "Om era gamla protokoll";
- the fields:
  - title;
  - info-table fields (none means no table);
  - agenda heading;
  - the fixed items, each with a label, a type (Formalia / Från förra veckan / Ämne / Övrigt),
    "Sist", ↑ ↓ and **Ta bort**. (The Må-runda type and its hide toggle were removed 2026-12; a
    format saved with a Må-runda item reads it as a plain Formalia item.)
  - numbering (1. / § / none);
  - tasks heading on/off with group by role/person;
  - notes heading on/off;
  - signatures.
- A Doc-paper preview of `skeletonBlocks(profile)` beside the fields (below them on narrow
  screens). While a field is invalid, the preview keeps the last valid profile.

The Swedish errors from `editorToProfile` (`lib/formats/editor.ts`) are listed under the fields,
for example "Titeln får inte vara tom.". While there are
errors, **Godkänn och använd** is disabled. It posts `POST /api/orgs/<id>/formats` and refreshes the
page. **Avbryt** drops the proposal; nothing is stored before approval.
`/design`: `format-learn-proposing`, `format-learn-editor`, `format-learn-error`.

**Lägg in punkter från stadgarna** (C1, `useFormatFlow`, in the Ändra menu) opens the Picker
in `doc-or-pdf` mode. It shows "Simon Says läser stadgarna …" while it calls
`POST /api/orgs/<id>/formats/stadgar`. The route reads a Google Doc as plain text, or a PDF of at
most 10 MB (a larger one gets 413 "Filen är för stor (max 10 MB)."). Then `FormatEditor` opens on
the standard Styrelseprotokoll with an editable list "Punkter som stadgarna kräver" (at most 15).
Approving stores it as `kind: "styrelseprotokoll"`. The stadgar themselves are never stored.
`/design`: `format-stadgar-editor`.

## Name round and speaker list (Task 11)

A new meeting opens in `name-round`: "Säg 'Jag heter …' en i taget"; voices appear as "Talare n …" while the page
polls `GET /api/meetings/<id>/speakers` (4 s, then 15 s while live). "Klar" `POST`s the same route: the server
reads the names from the session's first minutes (Claude, `lib/names/`), fills `speaker_map` for voices nobody has
named and adds new confident names to the förening's people; then the speaker list takes over. Without "Klar" the
tick runs the round itself once the session has ~2 min of speech, and the page leaves the round when it sees
`nameRoundDone`. Until a session's round has run the tick holds back its transcript lines, so they are written
with names. After a reconnect the new session's voices show "Vem är detta?" (labels restart per session) with the
meeting's names first as one-tap choices; its own round runs after ~2 min and fills only what is still open, unsure
guesses as "Anna?" + Stämmer. `PATCH` (starter only) renames a voice (through merge aliases); it applies to
transcript lines written afterwards and to the notes from the next tick.

## Dependencies

Tailwind CSS v4 (`tailwindcss`, `@tailwindcss/postcss`, `postcss.config.mjs`), shadcn/ui
(`components.json`; Radix through `radix-ui`, variants through `class-variance-authority`,
`clsx` + `tailwind-merge` for `cn()`, `tw-animate-css` for the dialog's enter animation). All
pinned to exact versions. One stylesheet: `app/globals.css` (tokens, theme, base layer). Fonts via
`next/font`.

## Meeting Docs on the förening page (0030)

Each meeting row shows the Doc only to someone who can open it, never a link to Google's
access-denied page. Access comes from recorded shares (`meeting_doc_shares`), not a Drive call per
page view (a member's drive.file grant is not expected to see a Doc it didn't create or pick):

| Viewer | Shows |
|---|---|
| the starter, or a member Simon Says shared the Doc with | **Dokument** (opens in a new tab) |
| any other member, Doc Simon Says created | **Få åtkomst** (`DocAccessButton` → `POST /api/meetings/<id>/doc-access`, shared through the starter's grant) → **Dokument**; if that fails (or after 3 presses in an hour): "Be <starter> dela dokumentet med dig." After a share: "Delat till <email>". |
| any other member, the förening's own agenda Doc | "Be <starter> dela dokumentet med dig." (Simon Says never shares a Doc it didn't create) |

The "Ett möte pågår" banner follows the same rule. New members get the earlier Docs Simon Says
created shared on join (after the redirect, so the first view may still show "Få åtkomst"). Under the list: "Mötesdokumenten
delas till <email> – öppna dem i Google med den adressen." Sharing always
goes through the starter's grant, and only while the starter is still a member. On the live page, "Dokumentet hamnade i din Drive" (warning, dismissable)
when the förening has a meeting folder but the starter's grant could not add to it.


## Läs in gamla protokoll (Översikt → Mål, admins)

`HistoryImport` (`components/views/HistoryImport.tsx`, steps in `DriveSteps.tsx`), no Google
Picker unless the admin says no to read access:

| Phase | Shows |
|---|---|
| `access` (the admin's stored grant lacks `drive.readonly`) | one calm paragraph on why (see the mappar and mötesnamn; opens only what you tick; stores nothing else) · **Ge åtkomst** (server action `requestDriveAccess` → Google's incremental consent → `/orgs/<id>/protokoll` → back here) · Avbryt. Back with `?drive=nej`: neutral banner + **Välj ett och ett i stället** (the old Picker flow). `?drive=fel`: danger banner. `?drive=konto` (another Google account came back): warning "Välj samma Google-konto som du är inloggad med: <email>". After "Ta bort läsåtkomst nu": success banner. |
| `folders` (step 1 of 2) | the förening's meeting folder pinned at the top and ticked · search box (by name, debounced) · Min enhet / Delade med mig / Delade enheter · breadcrumb · rows = checkbox + open (chevron), "Visa fler mappar" paging · chips of the ticked folders (max 20) · Ta med undermappar (on) · "tas bort automatiskt efter 24 timmar · Ta bort läsåtkomst nu" |
| `files` (step 2 of 2) | every Google Doc (and .docx, not selectable) in them, oldest first: title, date ("(gissat)" when not from the title), folder · Välj alla · already imported rows show a green check, "Redan inläst", no checkbox · Simon Says' own Docs disabled with a hint · templates/kallelser/dagordningar unticked with a hint · count line (max 60; amber over) · **Fortsätt med N protokoll** |
| `confirm` → `importing` → `dates` | as before (cost, `PrivacyNote`, **Läs in N protokoll**), the progress is a list: Väntar · Läser … · Inläst (green) · Gick inte (with the server's reason) |

Server: `POST /api/orgs/<id>/history/drive` (admins, the separate 24 h import grant, 0034 cap
120 folders listed / 10 min per user, metadata only, nothing stored; each importable row carries
a signed ticket the estimate/import routes require before using the read access);
`DELETE` = Ta bort läsåtkomst. Gallery: `org-overview-import-access`,
`-declined`, `-files`, `-progress`.

## Förbered möte, in the app (migration 0096)

Since PR D no agenda Doc is written; preparing came back inside Simon Says. `/orgs/<id>/forbered`
(`?datum=`, or `?event=<id>` for a calendar event) renders `PrepEditor`
(`components/views/PrepEditor.tsx`): one page, no steps. The **Dagordning** card: numbered rows with
the label edited in place (borderless; tint on hover and focus), ✎ for an optional note (a tinted
textarea that opens under the row), ↑ ↓ and a grey trash. "Från förra veckan" keeps its name and
can't be removed; under it the open tasks the start will carry, read live (`carriedPreview`): owner
and text only, never a status. "Lägg till punkt" adds before the closing items and "Övriga punkter".
**Mål att ta upp** below the card (tinted rows, "Lägg till"). Every change saves itself (`PUT
/api/orgs/<id>/forbered`, one request at a time, flushed on leave); a quiet "Sparat" in the card
header. "Klart" (and "Starta mötet" when the meeting is today) also adds a point typed but not added.

Every org kind but Privat (Företag too). Saved per meeting in `meeting_preps` (slot `event:<id>` or `date:<day>`). Who may start may prepare
(RLS); members read it when they can see the meeting. The Nästa möte card's prepared state shows the
agenda's page in the default template with "Ändra"; the start screen shows "Förberedd dagordning"
with "Starta med den" (on), and the meeting's outline is the agenda (notes under their headings).

## Förbered möte (todo #6, migration 0033; the Doc version, gone since PR D)

`/orgs/<id>/forbered` (any member; "Förbered möte" next to "Starta möte", whose "Nästa möte" row links the
next prepared agenda with "Dagordning" and "Ändra"). `PrepareMeeting` (container) / `PrepareMeetingView`
(`components/views/PrepareMeeting.tsx`), three steps under the title ("1. Möte — 2. Dagordning — 3. Klart"):

1. **Vilket möte?** Two radio cards, Veckomöte preselected (runs in the förening's default format,
   Styrelseprotokoll included) and Årsmöte (todo #15: no Styrelsemöte type; an agenda stored as one
   still opens as one), Datum (proposed:
   the last meeting's weekday, on or after today) and optional Tid (its time, to the quarter hour).
   "Ta fram dagordningen".
2. **Dagordning** (`GET /api/orgs/<id>/prepare`): one numbered list, each item an editable label with ↑ ↓
   and a grey trash (`danger-ghost`). "Från förra veckan" lists the previous meeting-of-that-kind's open
   tasks as the Doc will show them, each with a checkbox (untick = not on the agenda), under a grey line
   naming the source ("Öppna uppgifter från mötet 24 nov."). An imported protocol (0032) newer than the
   last real meeting and at most 60 days before the date is the source instead ("… från protokollet
   19 nov (inläst)."; its tasks are text lines, a ✓ klart never reaches the imported history). Nothing to
   carry: the line says why ("Inget tidigare möte än. Testmöten räknas inte." / "Senaste protokollet är
   från 20 aug — för gammalt för att ta med uppgifter."). "Lägg till punkt"
   (placeholder "T.ex. Fest på universitetet") adds before the items the format keeps last (the button
   or Enter); text still in the field when "Skapa dagordning" is pressed is added too, never lost. "Fler punkter"
   holds recurring Översikt topics ("Har tagits upp på N möten") and removed standing items, dashed, with
   "Lägg till". Above it, **"Mål att ta upp"** (todo #12): at most two approved goals as "Mål: <titel>",
   each with its reason ("Följ upp beslutet från förra veckan", "Inget nytt sedan 12 okt"; UI only,
   never in the Doc); "Lägg till" puts it on the agenda as a topic. Starta möte offers the same goals
   as checkboxes when it creates a new Doc. "Skapa dagordning" (primary, the only one) → "Skapar dokumentet …". Preparing again for a
   date that has one: info banner "Du ändrar en förberedd dagordning" and "Uppdatera dagordningen"; a
   date a meeting was held in: neutral banner, nothing editable.
3. **Klart**: success banner with the Doc name, what happens on meeting day, "Öppna dokumentet" (primary)
   and "Till <förening>". When someone had written in the Doc, a grey line says the order there was kept.

The Doc: `YYYY-MM-DD[ HH.MM] Dagordning – <förening>` in the meeting folder (else the preparer's own
folder), shared with the members, the format's skeleton with the chosen items; "Från förra veckan"
lines are written by the notes engine (`ss-prep-<id>-c<n>`), so the meeting adopts them and writes
"✓ klart" in the same line. Preparing again changes only Simon Says' untouched lines.

**Start screen.** Today's prepared agenda is the meeting: the line picks it by itself
(`live-agenda-today`). An upcoming one is offered under the line: "Starta med dagordningen från
<tisdag 1 december> kl. 18.00", grey "<typ> · <Doc-namn>", **Använd**. No format select once it
is used (the prepared format is used). If the starter's Google account can't edit it
yet (prepared by someone else, drive.file): a line saying so and **Öppna i Google-väljaren**. The
Picker-off fallback shows it too. `/design`: `org-start`, `org-prepared`, `prepare-*` (incl. `prepare-draft-import`,
`-no-meeting`, `-too-old`), `live-agenda-prepared`,
`live-agenda-prepared-picker`.


## Kom igång (onboarding, todo #5, migration 0035)

After "Skapa" the admin lands on `/orgs/<id>/kom-igang`: one step per screen, a progress rail with
one part per step (done = ink, skipped = grey, here = blue; never dots; each part jumps to its step;
the step's short name under it in whole words, two lines kept free on a phone so nothing moves),
"Steg n av N", the step's title and lead, and one footer (Tillbaka · Hoppa över · Fortsätt, "Klar"
on the last). Steps slide in from the right going forward, from the left going back
(`animate-step-in` / `-back`, off with reduced motion). Progress is saved on every Fortsätt /
Hoppa över (`org_onboarding`) and kept in `?steg=n`; the org page shows the admins a "Fortsätt
konfigurera (n av N)" card (`KomIgangCard`, Fortsätt · Dölj) until the guide is finished.

**Short since the 2026-11-29 walkthrough: no step that does nothing.**
- Förening: Namn och ikon → Styrelsen → Kalender → Mötesdokument → Era tidigare möten (valfritt) → Klart.
- Företag and annat: Namn, ikon och webbplats → Vilka jobbar här? → Kalender → Mötesdokument → Klart.
- What the org is is asked once, on the create form ("Vad är ni?" left the guide; a preset chosen
  there before is still honoured). "Så brukar ni ha möten" became a line on Klart: Klar sets
  Veckomöte for a förening that writes Google Docs (a format already chosen is kept). "Röster"
  lives in Inställningar only; "Koppla din AI" (per person) is a link on Klart. The retired ids
  stay valid in the database (`GUIDE_RETIRED`, `lib/onboarding/steps.ts`).
- A step is **klart only when its thing is done** (`stepOutcome`, checked on the server): a
  connected calendar, someone besides the admin on the list, old notes read in. Otherwise Fortsätt
  records "hoppades över". Namn and Mötesdokument always hold a real choice.
- **Klar on the last step finishes the guide** (`completed_at`), whatever was skipped: the card
  goes, Inställningar → Föreningen offers "Visa Kom igång igen". An org whose remaining steps are
  all handled shows no card either.
- **Kalender and Mötesdokument are two small moments** (2026-11-29, `ConnectSteps.tsx`,
  `ConnectMoment.tsx`). Kalender: "Ska vi hålla koll på era möten?", one line (Simon Says only
  reads), "Koppla Google-kalendern". Back from Google connected, the button shrinks into a green
  circle (clip-path), the check draws itself and the line says what we see ("Klart! Vi ser 3 möten
  den närmaste veckan.": a count of the next seven days, read with the user's own grant; 0 says
  the week is empty, unreadable just says connected). Mötesdokument: "Var ska anteckningarna
  bo?", the tiles; once the server saved the pick, the tile gets a check that draws itself and one
  line says what it means. The detail (automatic documents, a shared folder, the förening's
  account; Ladda upp's limits) is behind "Hur funkar det?", open by itself when there is a status
  to see. In both the step is recorded klart at once (the server checks) and its part of the rail
  springs to done; a step done before shows its check calmly, nothing replayed. Each part
  60-340 ms (CSS, `connect-*`), the line's slot keeps its height (CLS 0), the line is announced
  once (polite live region), and reduced motion shows the end at once. A page load opens its step
  without the slide.
- Copy follows the documents' place: in Ladda upp mode nothing promises a Google Doc (the step's
  lead, Era tidigare möten offers files, Möten's empty state, Klart starts instead of prepares).
- Old meeting notes are offered in one place only: Era tidigare möten.

Kom igång is a checklist, not a second editor: each step renders the very component Inställningar
uses (`useOrgDetails` + `LogoStep`, `OrgBoard`, `MeetingFolderSetting`, Konto's calendar), a step
already done says where its setting lives now ("Klart. Det här ändrar du när som helst under
Inställningar → …"), and Klart's done rows link there ("Ändra"). Once an admin has hidden the card,
`/kom-igang` redirects to Inställningar.

1. **Namn och ikon**: the name, and ONE square icon, Slack-style (0076). Picking or dropping an
   image opens "Redigera ikon" (`IconEditor`, a Dialog; a bottom sheet on a phone): the image in a
   square frame with a rounded mask, drag / pinch / wheel / slider / arrows / + − to crop,
   Återställ, a background (Transparent / Vit / Svart / Egen färg; a new upload starts on the one
   its pixels call for, `suggestBg`: white behind dark artwork on transparency, near-black behind
   light, a flat edge colour for opaque images) with a contrast hint, and live previews at 36 and
   48 px on the light and the dark surface. Spara sends the 512×512 square rendered in the browser,
   the original (≤ 2048 px, first upload only) and the crop + background to
   `POST /api/orgs/<id>/logo`, which re-encodes both (sharp: PNG/JPEG/WebP, size and pixel limits,
   metadata dropped) into `org-logos/<id>/logo` and `org-icon-originals/<id>/original` (members
   read, admins write) and `orgs.icon_crop` / `icon_bg` / `icon_original_at`; "Redigera ikon"
   re-opens the original with that crop. The editor opens like Slack's: the artwork (without its
   transparent or flat-colour margin) fills the square, and the admin zooms out for more. Logos
   from before 0076 are turned into the same square once, by hand, with
   `scripts/backfill-org-icons.ts` (idempotent; a logo that can't be read is marked and shown as
   it is). The original is readable by the org's admins only.
   `OrgIcon` draws it everywhere at a fixed square size (24 / 36 / 48 / 112 px, ~22% radius), the
   name as text beside it: no tile, padding or ring (the icon's own background decides in light
   and dark); without one, the first letter on a tint. Never in the Docs. Behind a quiet disclosure, "Om
   föreningen och länkar (valfritt)": the same fields as Inställningar → Föreningen, saved on
   Fortsätt only when changed.
2. **Styrelsen**: ONE list (`boardRows`, `lib/people/board.ts`): people (name, role) plus members
   nobody has named yet ("Namn saknas" + Lägg till namn, prefilled with the admin's own Google name
   on their row). A new förening's creator is on it from the start, by their Google name (else the
   address before @), linked (`nameCreator`, as a Företag's creation does). An e-mail invites
   (`set_person_email`): the person is linked to the member account with that address now or when
   they join (`org_members` trigger). "Skicka inbjudan" on the row sends the invite e-mail; under
   the list, folded, "Bjud in via mejl" (below) and "Dela länk". The same `OrgBoard` as
   Inställningar. Status line: "Har konto" (green) · "e-post · Inbjudan: skickad <datum>" / "ingen
   inbjudan skickad än" · "Bara namn". The Personer panel shows "Inbjuden · e-post".
3. **Kalender**: why, and Koppla kalender (Google's consent comes back to this step).
4. **Mötesdokument**: the three tiles (Google Drive · OneDrive "Kommer snart" · Ladda upp). Google
   Drive needs no setup: **automatic documents** (`AutoDocs`), a Doc in the starter's Drive in
   "Simon Says – <org>", shared as writer (no re-sharing) with the members who may see the meeting;
   "Välj en delad mapp" (the Picker) and the förening's own Google account are the quiet second
   choice for a board that has a shared folder. A Företag has no folder choice at all.
5. **Era tidigare möten (valfritt)**: Google Drive: explains the import and links to
   `/orgs/<id>/protokoll` ("Se hur många möten det blir" before anything is read). Ladda upp: the
   file upload (`ProtocolUpload`) right in the step.

**Klart**: what was done (✓) and skipped (– · Gör nu), "Förbered första mötet →" (primary; "Starta
första mötet" for a Företag and in Ladda upp mode), "Prova ett testmöte" (app admins), and two quiet
lines: the format ("Protokollen skrivs som Veckomöte. Byt format …") and "Koppla din AI".
`/design`: `onboarding-*`, `org-kom-igang`, `orgs-logos`.

## Om oss (todo #13, migration 0044)

The förening's short text (plain text, ≤ 600 characters, line breaks kept) and links to its
website, Facebook and Instagram. Admins edit them in Inställningar → Föreningen and in Kom igång step 1 (the
same editor, `useOrgDetails` in components/settings/OrgDetails.tsx); `saveProfileAction` parses with `lib/orgs/profile.ts` (https only;
Facebook/Instagram must be that host exactly; "@exempel" → `https://instagram.com/exempel`) and saves
through the normal org update (column grant, `orgs_update`: admins). The columns' checks accept only
that canonical form. Members see it in the page header under the badge (`OrgAbout`): the text, then
ghost icon buttons (`IconGlobe`, `IconFacebook`, `IconInstagram`; outline glyphs in our stroke, not
the brands' filled marks) with accessible names "… (öppnas i ny flik)", `target="_blank"`,
`rel="noopener noreferrer"`. Nothing renders when everything is empty. `/design`: `org-member-about`,
`org-admin` (the form), `onboarding-1-about`.

## Sammanfattning efter mötet (Simon's todo, migration 0037)

**Setting** (Inställningar, admins; `SummarySettingsForm`, `updateSummaryAction` → `set_summary_settings`):
four radio cards, **Till de som missade mötet** (default) · Till alla · Till utvalda personer · Av. "Utvalda"
opens a checkbox list of the people list (no address: disabled, "Ingen e-postadress"). Other modes show how many people have an address. Ticks are kept when the mode changes.

**When**: `finishMeeting` sets the meeting `done`, then `trySendMeetingSummaries` (best effort, never changes the
end); the 5-minute cron (`sendPendingSummaries`) sends what that skipped: a Doc paused at the end (after its final
pass), a failed attempt; only meetings that ended in the last 48 h. Once per meeting (`meetings.summary_state`
claimed atomically: null → `sending` → `sent`) and per person (`meeting_summary_sends`, inserted before the
mailer is called; a failed send is not retried). The loop stops before the caller's deadline and the cron resumes
`sending` meetings, also one whose function died mid-loop. A recipient whose preference check can't be answered
is not claimed (the meeting stays `sending` and the next sweep retries); a meeting still `sending` after 48 h
becomes `partial` (event with counts). Never for a Testmöte, never when the meeting has no decision, open task or other note.

**Who** (`lib/summaries/recipients.ts`): only the förening's people with an address (the linked account's,
else `people.email`), deduplicated. Present = a named voice (speaker map, merges), a Närvarande name (full or
first name; an ambiguous first name counts all of them as present), or the starter's account. Attendance is
*certain* only when someone was identified by voice or Närvarande (the starter alone doesn't count) and no voice
is unnamed ("Talare 2" on a shared mic, "Anna?") and no Närvarande text names nobody in the list ("hela
styrelsen", "alla"); otherwise "missed" sends nothing (`uncertain`, with the count
of unnamed voices in the event) and "alla"/"utvalda" send with neutral wording. Every send goes through the e-mail gate
(`sendUserMail`, category `meeting_summary`, 0039): whoever said no never gets it (counted as `optedOut`); a person whose member link was removed (`summary_removed_at`) gets nothing by the old address. E-mail
addresses are written only by the admin functions.

**The e-mail** (`lib/summaries/email.ts`, design A "Calm Geist" from the invite e-mail): subject
"Sammanfattning: <förening> <24 november>", "Du missade mötet 24 november" (or "Mötet 24 november"),
**Dina uppgifter** first in a grey box (owner id, name or role), Beslut, (Övriga) uppgifter with owners, Övrigt
(max 3); lists capped with "… och N till i protokollet"; no info cells, no done tasks.
**Öppna protokollet**: the Doc for the starter and members it was shared with; other members go to the meeting's
row on the förening page (`#mote-<id>`, Få åtkomst); people without an account get the Doc with a line on asking
for access. Footer: "Ändra vilka som får sammanfattningar" (admins) · **Avsluta prenumeration** (the address's `/mejl`
page, `k=meeting_summary`); headers from `listUnsubscribeHeaders` (one-click `POST /api/mejl/avsluta`). Logs and the `summary` event hold counts only.
`/design`: `org-summary-*`, `summary-email*` and `org-admin`. Screenshots:
`emails/summary/shoot.sh` (desktop/phone, light/dark, into `.superpowers/meeting-summary/`).

## Bjud in via mejl (migration 0038)

Admins type or paste addresses (comma, semicolon or new line; "Namn <adress>" works) in the Bjud in
panel on the förening page and in Kom igång → Styrelsen (`InviteByEmail`). The hint counts valid
addresses, marks members ("är redan medlem") and what isn't e-mail. "Visa mejlet" previews the e-mail
(React, never injected HTML). "Skicka N inbjudningar" → `POST /api/orgs/<id>/invites`; each address
gets a line: Skickat (green) · Redan medlem · Ogiltig adress · Misslyckades + Försök igen · Redan
inbjuden · limits. "Skickade inbjudningar" lists every invite (Skickad · Misslyckades · Har gått med,
with time) with "Skicka igen", once per address per 24 h ("Igen <tid>" after). The link to copy stays
under it ("Eller dela länken själv").

The e-mail is design A, "Calm Geist" (`lib/invites/email.ts`; reference rendering
`emails/invite/a.html` + `a.txt`, screenshots with `emails/invite/shoot.sh`): wordmark, one card,
"Gå med i <förening>", one paragraph, one black button with the förening's join link, the link as
text, and the footer "Du får det här mejlet för att <namn> lade till din adress … Väntade du dig inte
mejlet kan du strunta i det". Subject "<namn> bjuder in dig till <förening> på Simon Says"; Reply-To
is the admin. Two other directions were considered and dropped: B, a warmer letter with the
förening's initial and a "what you get" list, and C, a richer card with steps and a preview of a
meeting Doc. A was chosen as the calmest and closest to the app.

Limits (`claim_invite_send`): 50 per förening and 200 per admin in 24 h; members are skipped; the
invite turns "Har gått med" when someone joins with that confirmed address. No addresses in logs.
A förening or inviter name that looks like a link or address (`looksLikeLink`: `://`, `www.`, `@`,
`x.se`) is refused with a sentence asking to rename it (the form says so up front); every dot in a
name gets a zero-width non-joiner in the e-mail, and the subject is cut at 80 characters. The form
sends 10 addresses per request (two at a time, no new send after 40 s: "Hann inte skickas"). A
timeout or 5xx is "Osäkert – kan ha skickats"; Försök igen reuses the send's Resend Idempotency-Key,
so it can't arrive twice. Sends hung in `sending` for 5 min are swept to `uncertain` by the import cron.
Every invite goes through the mail-settings gate (0039, `sendUserMailDetailed`, category
`invite`), checked before `claim_invite_send` so an address that said no uses no quota: its line says
"Vill inte ha mejl" (no retry). Each e-mail carries the recipient's own settings link
(`emailPrefsUrl`) in the footer and List-Unsubscribe headers.
`/design`: `invite-email*`.

## Privat (migration 0045)

The user's own space (`docs/superpowers/specs/2026-11-26-privat-design.md`): an org of kind
`privat` with exactly one member, created on the first visit to `/privat` (`ensure_my_privat_space`).
"Privat" sits first in the top rail; the space never shows in the förening list, its `/orgs/<id>`
pages redirect to `/privat`, invites are refused. Copy: `lib/i18n/messages/*/privat.json`.

- `/privat` (`PrivatHomeView`): "Spela in", a running recording on top, the contexts (most recently
  used first) with "N öppna uppgifter" badges. Empty state explains the e-mail.
- Before recording: the live page's consent step with `ContextPicker` in the agenda slot: "Vad gäller
  inspelningen?" (native select, last used or the context you came from preselected, "Nytt
  sammanhang…" adds one inline; first time: a text field prefilled "Övrigt") and the check "Skriv även i
  ett Google-dokument" (off: no Google call at all, the notes stay in `note_items`). Everything else
  is the live engine as for a förening; the copy says the notes stay in Privat and the summary comes
  by e-mail.
- `/privat/<context>` (`ContextView`): Öppna uppgifter (tick = saved at once, a failed save puts it
  back and says so; "Klara nyligen" to undo), Beslut och bra att veta (newest first), Återkommer ofta
  (people and topics in 2+ recordings), Inspelningar, and "Radera sammanhanget" (confirm; deletes its
  recordings).
- `/privat/mote/<id>` (`PrivatMeetingView`): the summary, the recording's tasks (tickable), Beslut,
  Öppna frågor, Sedan sist (klart in green, öppen / inte nämnd in grey: words, no dots), Bra att
  komma ihåg, "Radera inspelningen". Pending / nothing heard / failed are one calm banner each.
- The e-mail (`lib/privat/email.ts`, design A like the invite and summary mails, sv/en by the
  recorder's saved language): context as heading, date, summary, Mina uppgifter (boxed), Beslut,
  Andras uppgifter, Öppna frågor, Sedan sist, Bra att komma ihåg, "Öppna i Simon Says". Category
  `private_summary` ("Sammanfattning av mina inspelningar") in Mejlval.

`/design`: `privat-*`, `live-privat-*`.

## Hem: Mina uppgifter (no migration)

The page after sign-in (`/hem`, "Hem" first in the top rail, the wordmark leads there too; a
brand-new user with no förening and nothing in Privat goes to `/orgs`). Copy:
`lib/i18n/messages/*/home.json`. Logic: `lib/home/` (pure matching in `tasks.ts`, reads in `load.ts`
with the user's own client, ticks in `complete.ts`).

- **Mina uppgifter**: only the user's own tasks: a förening task whose owner is a person linked to
  them (`people.member_user_id`) by link, name or a role they hold there; a Privat task with no other
  owner. Finished real meetings only; a carried task once (its newest copy). Sorted by deadline (none
  last). Each row says, in this order: the task; when ("Senast fre 4 dec", "Senast imorgon",
  "Försenad, skulle vara klar …" in red text, "När: till nästa möte", or "Ingen deadline" in grey);
  "Klart när: …"; where it came from ("Paddelklubben · Från mötet 26 nov", a link to the meeting).
  A line above the list counts them ("6 öppna uppgifter · 1 försenad").
- Filter per space: toggle buttons (`aria-pressed`) from 48rem, one labelled native select on phones.
  "Visa klara" (Switch) adds the 30 newest done tasks.
- **Ticking**: the row is done at once with "Markerad som klar. Ångra" for 5 s; only then is it saved
  (`POST /api/mina-uppgifter/klart`, keepalive when the page closes), so undo never touches the Doc.
  Then the row says what happened: "”✓ klart” står nu i dokumentet", or "Klar här. **Bocka av i
  dokumentet också**…" + "Öppna dokumentet" when the line is the human's (edited, deleted, never
  written) or the Doc couldn't be reached. Only the owner or a förening admin may tick.
- **Senaste mötena**: 6 newest finished meetings across spaces: title (or "Möte 26 nov"), space and
  day, "3 beslut · 5 uppgifter". A förening meeting opens `/orgs/<id>/mote/<meetingId>`
  (`OrgMeetingView`: summary line, Beslut, Uppgifter with who · when and Klart när, tickable for the
  owner or an admin, "Öppna dokumentet"); a Privat one its `/privat/mote/<id>`.
- Empty states teach: no tasks ("När någon på ett möte säger att du tar något…"), all done, nothing
  in one space, no meetings yet, and a banner when the user isn't linked to anyone in a förening's
  people list ("Be en admin skriva in din e-postadress vid ditt namn").

`/design`: `home`, `home-ticked`, `home-done`, `home-empty`, `home-all-done`, `org-meeting`.

## Hem: Sök och Fråga (migration 0101)

A search field at the top of Hem, in the first HTML (`components/home/MeetingSearch.tsx`; copy
`home.search`). Logic: `lib/search/` (pure `query.ts`, reads in `read.ts`, Fråga in `ask.ts`).

- **Sök** (free): Postgres full-text search as the user (`search_meetings`, 0101: the same rules
  as the meeting pages, transcript lines only where `transcript_visible`). Results as you type
  (250 ms pause) and on Enter, one row per meeting or imported protocol: title, space · day, up to
  three lines with the matched words marked (private-use markers from `ts_headline`, rendered as
  `<mark>`, never HTML). A decision or task with a moment links to `?moment=<id>` on the meeting
  page, which opens its "Visa var det sades" sheet.
- **Fråga** (one Haiku call, on Enter or the button only): the best 15 lines of an any-word search,
  answered briefly in the question's language; every sentence cites numbered sources (links), and
  a sentence without a valid source is dropped. Nothing found: "Vi hittar inget om det", no call.
  50 questions per user and UTC day (`mcp_rate_take`), the global spend cap first.
- Keyboard: Enter searches or asks, Esc clears, ↓/↑ move between the field and the results.
