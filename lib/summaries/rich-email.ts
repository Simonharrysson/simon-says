import { defaultLocale, type Locale } from "@/lib/i18n/config";
import { translator, type Translator } from "@/lib/i18n/translator";
import { formatDuration } from "@/lib/format";
import { resolveOwner, resolveOwners, type RolePerson } from "@/lib/people/roles";
import type { StoredSummary } from "./ai";
import { SANS, emailShell, escapeHtml, genitive, meetingHeading, sectionTitle, summarySubject, weekdayDayMonth, type RenderedEmail } from "./email";

// The summary e-mail in the Pocket AI layout (0085), from the meeting's stored structured summary:
// a specific title, one meta line (förening · day · length), the gist in bold, then Diskussion
// (one block per topic, its name alone: no "· N min"), Beslut, Att göra (per person, "Du" first), Öppna frågor,
// Taltid (bars; only when the speakers are known) and the links. Terse and calm, in the design A
// frame of email.ts (light/dark, phone padding). The labels are in the recipient's language; the
// summary's own text stays in the language it was written in. Pure; every text is escaped.

export interface RichEmailInput {
  locale?: Locale;
  orgName: string;
  startedAt: string;
  /** THE meeting's title (lib/meetings/title.ts), as its page shows it; null/empty: "Mötet 24 november". */
  meetingTitle?: string | null;
  summary: StoredSummary;
  /** The person the e-mail is for: their tasks are "Du". */
  recipient: { id: string };
  /** The förening's people, to tell whose task is whose (name, first name or role). */
  people: RolePerson[];
  /** "Protokollet": where the notes are for this recipient (accessFor); null: none. */
  docHref: string | null;
  /** "Mötet i Simon Says": the meeting's page, only for someone with an account there. */
  meetingHref: string | null;
  accessNote: string | null;
  settingsHref: string | null;
  unsubscribeHref: string;
}

export interface TaskGroup {
  /** The recipient's own group ("Du"). */
  mine: boolean;
  /** Null: nobody named. */
  name: string | null;
  tasks: { text: string; due: string | null; ownerSaid?: true }[];
}

/** Tasks per person: the recipient's own first ("Du"), then each person in order, nobody's last. */
export function groupTasks(summary: Pick<StoredSummary, "tasks">, recipientId: string, people: RolePerson[]): TaskGroup[] {
  const groups = new Map<string, TaskGroup>();
  for (const t of summary.tasks) {
    const owner = t.owner?.trim() || null;
    const person = owner ? resolveOwner(owner, people) : null;
    // A shared owner text ("Erik och Anna") is the recipient's when it names them (as Mina uppgifter).
    const mine = person ? person.id === recipientId : owner ? resolveOwners(owner, people).some((p) => p.id === recipientId) : false;
    const key = mine ? "\u0000me" : person ? `p:${person.id}` : owner ? `o:${owner.toLocaleLowerCase()}` : "\u0001none";
    const name = mine ? null : (person?.name ?? owner);
    const g = groups.get(key) ?? { mine, name, tasks: [] };
    g.tasks.push({ text: t.text, due: t.due, ...(t.ownerSaid ? { ownerSaid: true as const } : {}) });
    groups.set(key, g);
  }
  const all = [...groups.values()];
  return [...all.filter((g) => g.mine), ...all.filter((g) => !g.mine && g.name), ...all.filter((g) => !g.mine && !g.name)];
}

const tr = (i: RichEmailInput): Translator => translator(i.locale ?? defaultLocale);
const orgOf = (i: RichEmailInput) => ((i.locale ?? defaultLocale) === "sv" ? genitive(i.orgName) : i.orgName);

/** The heading: the meeting's one title, never the AI summary's; never empty. */
const heading = (i: RichEmailInput) => meetingHeading(i.meetingTitle, i.startedAt, i.locale ?? defaultLocale);

function metaLine(i: RichEmailInput): string {
  const locale = i.locale ?? defaultLocale;
  const d = i.summary.durationSeconds;
  return [i.orgName, weekdayDayMonth(i.startedAt, locale), d != null && d >= 60 ? formatDuration(d, locale) : null].filter(Boolean).join(" · ");
}

/** 0090: an owner from what they said is never shown as assigned: "(sa det själv)". */
const taskText = (t: Translator) => (x: { text: string; due: string | null; ownerSaid?: true }) =>
  `${x.text}${x.due ? ` (${x.due})` : ""}${x.ownerSaid ? ` ${t("tasks.summary.ownerSaid")}` : ""}`;

// ---------------------------------------------------------------------------------------------
// Plain text

export function renderRichText(i: RichEmailInput): string {
  const t = tr(i);
  const s = i.summary;
  const upper = (x: string) => x.toLocaleUpperCase(i.locale ?? defaultLocale);
  const out: string[] = [heading(i), metaLine(i), "", ...(s.gist ? [s.gist, ""] : [])];
  if (s.topics.length) {
    out.push(upper(t("emails.summary.rich.discussion")), "");
    for (const topic of s.topics) {
      out.push(topic.name, ...topic.bullets.map((b) => `- ${b}`), "");
    }
  }
  if (s.decisions.length) out.push(upper(t("emails.summary.rich.decisions")), ...s.decisions.map((d) => `- ${d}`), "");
  const groups = groupTasks(s, i.recipient.id, i.people);
  if (groups.length) {
    out.push(upper(t("emails.summary.rich.todo")));
    for (const g of groups) out.push(g.mine ? t("emails.summary.rich.you") : (g.name ?? t("emails.summary.rich.noOwner")), ...g.tasks.map((x) => `- ${taskText(t)(x)}`));
    out.push("");
  }
  if (s.openQuestions.length) out.push(upper(t("emails.summary.rich.questions")), ...s.openQuestions.map((q) => `- ${q}`), "");
  if (s.talk.length) out.push(upper(t("emails.summary.rich.talk")), ...s.talk.map((x) => `- ${x.name} ${x.pct} %`), "");
  if (i.docHref) out.push(`${t("emails.summary.rich.openDoc")}: ${i.docHref}`);
  if (i.meetingHref) out.push(`${t("emails.summary.rich.openMeeting")}: ${i.meetingHref}`);
  if (i.accessNote) out.push(i.accessNote);
  out.push("", "--", "Simon Says", t("emails.summary.rich.source"), t("emails.summary.why", { orgOf: orgOf(i) }));
  if (i.settingsHref) out.push(t("emails.summary.settingsText", { url: i.settingsHref }));
  out.push(t("emails.summary.unsubscribeText", { url: i.unsubscribeHref }));
  return out.join("\n");
}

// ---------------------------------------------------------------------------------------------
// HTML

const P = (cls: string, style: string, html: string) => `<p class="${cls}" style="margin:0; font-family:${SANS}; ${style}">${html}</p>`;

function bullets(items: string[], cls = "ink-2", color = "#4d4d4d"): string {
  const rows = items.map(
    (x) =>
      `<tr><td valign="top" class="ink-3" style="width:18px; padding:0 0 6px 0; font-family:${SANS}; font-size:15px; line-height:23px; color:#666666;">&ndash;</td>` +
      `<td valign="top" class="${cls}" style="padding:0 0 6px 0; font-family:${SANS}; font-size:15px; line-height:23px; color:${color};">${escapeHtml(x)}</td></tr>`,
  );
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${rows.join("")}</table>`;
}

const section = (title: string, body: string) => `<tr><td style="padding:0 0 28px 0;">${sectionTitle(escapeHtml(title))}${body}</td></tr>`;

function talkBars(talk: StoredSummary["talk"]): string {
  const rows = talk.map((x) => {
    const pct = Math.max(1, Math.min(100, Math.round(x.pct)));
    // The bar: a tinted track (no border) with a filled cell; the % in words beside it.
    const bar =
      `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>` +
      `<td class="bg-sunk" style="background-color:#f2f2f2; border-radius:4px; height:8px; line-height:8px; font-size:0;">` +
      `<table role="presentation" width="${pct}%" cellpadding="0" cellspacing="0" border="0"><tr><td class="bar-fill" style="background-color:#8f8f8f; border-radius:4px; height:8px; line-height:8px; font-size:0;">&nbsp;</td></tr></table>` +
      `</td></tr></table>`;
    return (
      `<tr><td valign="middle" class="ink" style="width:34%; padding:0 12px 10px 0; font-family:${SANS}; font-size:15px; line-height:22px; color:#171717;">${escapeHtml(x.name)}</td>` +
      `<td valign="middle" style="padding:0 0 10px 0;">${bar}</td>` +
      `<td valign="middle" align="right" class="ink-3" style="width:48px; padding:0 0 10px 12px; font-family:${SANS}; font-size:14px; line-height:22px; color:#666666; white-space:nowrap;">${pct} %</td></tr>`
    );
  });
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${rows.join("")}</table>`;
}

const link = (href: string, label: string) =>
  `<a class="link" href="${escapeHtml(href)}" target="_blank" style="color:#0068d6; text-decoration:none; font-weight:500;">${escapeHtml(label)}</a>`;

export function renderRichHtml(i: RichEmailInput): string {
  const t = tr(i);
  const s = i.summary;
  const blocks: string[] = [];

  if (s.topics.length) {
    const topics = s.topics
      .map((topic, n) => {
        return (
          `<div style="padding:${n ? "14px" : "0"} 0 0 0;">` +
          P("ink", "padding:0 0 6px 0; font-size:16px; line-height:24px; font-weight:600; color:#171717;", escapeHtml(topic.name)) +
          bullets(topic.bullets) +
          `</div>`
        );
      })
      .join("");
    blocks.push(section(t("emails.summary.rich.discussion"), topics));
  }
  if (s.decisions.length) blocks.push(section(t("emails.summary.rich.decisions"), bullets(s.decisions, "ink", "#171717")));
  const groups = groupTasks(s, i.recipient.id, i.people);
  if (groups.length) {
    const html = groups
      .map(
        (g, n) =>
          `<div style="padding:${n ? "12px" : "0"} 0 0 0;">` +
          P("ink", "padding:0 0 6px 0; font-size:15px; line-height:23px; font-weight:600; color:#171717;", escapeHtml(g.mine ? t("emails.summary.rich.you") : (g.name ?? t("emails.summary.rich.noOwner")))) +
          bullets(g.tasks.map(taskText(t)), g.mine ? "ink" : "ink-2", g.mine ? "#171717" : "#4d4d4d") +
          `</div>`,
      )
      .join("");
    blocks.push(section(t("emails.summary.rich.todo"), html));
  }
  if (s.openQuestions.length) blocks.push(section(t("emails.summary.rich.questions"), bullets(s.openQuestions)));
  if (s.talk.length) blocks.push(section(t("emails.summary.rich.talk"), talkBars(s.talk)));

  const links = [i.docHref ? link(i.docHref, t("emails.summary.rich.openDoc")) : "", i.meetingHref ? link(i.meetingHref, t("emails.summary.rich.openMeeting")) : ""]
    .filter(Boolean)
    .join(` <span class="ink-3" style="color:#666666;">&middot;</span> `);

  const footer =
    `${escapeHtml(t("emails.summary.rich.source"))}<br>${escapeHtml(t("emails.summary.why", { orgOf: orgOf(i) }))}<br>` +
    (i.settingsHref
      ? `<a class="link" href="${escapeHtml(i.settingsHref)}" target="_blank" style="color:#0068d6; text-decoration:none;">${escapeHtml(t("emails.summary.settings"))}</a> &middot; `
      : "") +
    `<a class="link" href="${escapeHtml(i.unsubscribeHref)}" target="_blank" style="color:#0068d6; text-decoration:none;">${escapeHtml(t("emails.summary.unsubscribe"))}</a>`;

  const card = `              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td style="padding:0 0 28px 0;">
                    <h1 class="ink h1" style="margin:0 0 8px 0; font-family:${SANS}; font-size:26px; line-height:32px; font-weight:600; letter-spacing:-0.5px; color:#171717;">${escapeHtml(heading(i))}</h1>
                    ${P("ink-3", `padding:0${s.gist ? " 0 20px 0" : ""}; font-size:14px; line-height:20px; color:#666666;`, escapeHtml(metaLine(i)))}${
                      s.gist ? `\n                    ${P("ink", "font-size:17px; line-height:26px; font-weight:600; color:#171717;", escapeHtml(s.gist))}` : ""
                    }
                  </td>
                </tr>
                ${blocks.join("\n                ")}${
                  links
                    ? `
                <tr>
                  <td class="rule" style="border-top:1px solid #ebebeb; padding:20px 0 0 0;">
                    ${P("", "font-size:15px; line-height:22px;", links)}${
                      i.accessNote ? `\n                    ${P("ink-3", "padding:12px 0 0 0; font-size:13px; line-height:20px; color:#666666;", escapeHtml(i.accessNote))}` : ""
                    }
                  </td>
                </tr>`
                    : ""
                }
              </table>
`;
  return emailShell({ locale: i.locale ?? defaultLocale, docTitle: heading(i), preview: s.gist || heading(i), card, footer });
}

/** A web address in the model's text, made unclickable ("https[:]//x", "www[.]x"): the e-mail links only to us. */
export const defang = (s: string) => s.replace(/\b(https?|ftp):\/\//gi, "$1[:]//").replace(/\bwww\./gi, "www[.]");

/** The summary with every model-written text defanged. */
export function defangSummary(s: StoredSummary): StoredSummary {
  return {
    ...s,
    ...(s.title !== undefined ? { title: defang(s.title) } : {}),
    gist: defang(s.gist),
    topics: s.topics.map((t) => ({ ...t, name: defang(t.name), bullets: t.bullets.map(defang) })),
    decisions: s.decisions.map(defang),
    tasks: s.tasks.map((t) => ({ ...t, owner: t.owner === null ? null : defang(t.owner), text: defang(t.text), due: t.due === null ? null : defang(t.due) })),
    openQuestions: s.openQuestions.map(defang),
    talk: s.talk.map((x) => ({ ...x, name: defang(x.name) })),
  };
}

/** Subject, preview, HTML and text for one recipient. */
export function renderRichSummaryEmail(input: RichEmailInput): RenderedEmail {
  const i = { ...input, summary: defangSummary(input.summary) };
  return {
    subject: summarySubject(i.orgName, i.startedAt, i.locale),
    preview: i.summary.gist || heading(i),
    html: renderRichHtml(i),
    text: renderRichText(i),
  };
}
