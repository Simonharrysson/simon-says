"use client";

import { useLocale, useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { Presence, PresenceLi } from "@/components/motion/Presence";
import { MomentLink } from "@/components/home/Moments";
import { Button } from "@/components/ui/button";
import { IconCheck, IconPlus, IconTrash } from "@/components/ui/icons";
import { clockTime, longDay } from "@/lib/privat/format";
import type { DocGroup, DocLine, LineKind, MeetingDocument as MeetingDocumentModel } from "@/lib/document/model";
import type { EditResult, LineOp } from "@/lib/document/ops";
import { MAX_LINE, newLineId, shortDue } from "@/lib/document/ops";
import { lineFamily } from "@/lib/document/counts";
import { cn } from "@/lib/utils";

// The meeting's protocol as one calm page (spec 2026-12-02, PR A): the live page, the meeting page
// and the start card's preview (components/views/StartPreview.tsx, from previewDocument) render
// this. Props only: give it `onEdit` and a person can change it line by line (click a line, add a
// line under an item, tick a task, set who and when, delete); without it the document is
// read-only. A preview's lines still to come (`skeleton`) are quiet bars where the words will be.
// No frame of its own: the caller's card is the frame, and inside it only tints and dividers
// (never a box in a box).

export interface DocumentPerson {
  id: string;
  name: string;
}

export interface MeetingDocumentProps {
  /** Undefined: not read yet (a quiet placeholder of the same height). */
  doc: MeetingDocumentModel | undefined;
  /** The org's people, for "Vem" (editing only). */
  people?: DocumentPerson[];
  /** Present: the viewer may edit. Resolves when the server has the change (then the caller re-reads). */
  onEdit?: (op: LineOp) => Promise<EditResult>;
  /** The meeting is running: the empty state says it fills in. */
  live?: boolean;
  /** Title, date and who was there on top (off where the page already shows them). */
  header?: boolean;
  /** The title in that header (off where the page's own header already says it). */
  showTitle?: boolean;
  /** Heading level of the title (items are one below). */
  level?: 2 | 3;
  /** Task lines this editor may not tick (after the meeting: someone else's task); their box is read-only. */
  untickable?: string[];
  /** "Visa var det sades" after a line (its id → said at, ms; no time on screen): only where the viewer may follow it (inside a MomentsProvider). */
  moments?: Record<string, number>;
  /** /design only: a line open in the editor from the start ("add:<group key>": the add form). */
  initialEditing?: string | null;
  className?: string;
}

type Override = { patch?: Partial<DocLine>; deleted?: boolean; seq: number };
type Added = { tempId: string; anchor: string; line: DocLine };

const errorKey = (r: EditResult) => (r.ok ? null : r.error === "doc_failed" ? "errorDoc" : r.error === "doc_line_not_ours" ? "errorLine" : "errorOther");

/** The document, with local (optimistic) changes until the next read shows them. */
export function MeetingDocument({ doc, people = [], onEdit, untickable, moments, live, header = true, showTitle = true, level = 2, initialEditing = null, className }: MeetingDocumentProps) {
  const t = useTranslations("document");
  const locale = useLocale() === "en" ? "en" : "sv";
  const [overrides, setOverrides] = useState<Record<string, Override>>({});
  const [added, setAdded] = useState<Added[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<string | null>(initialEditing?.startsWith("add:") ? null : initialEditing);
  const [adding, setAdding] = useState<string | null>(initialEditing?.startsWith("add:") ? initialEditing.slice(4) : null);
  const seq = useRef(0);
  // Heading ids unique on the page (a card's preview and a meeting's document can share one).
  const uid = useId();
  // Changes confirmed by the server up to this sequence number are in the next read.
  const settled = useRef(0);
  // A fresh read replaces what we showed in the meantime (the server has it, or someone else won).
  const lastDoc = useRef(doc);
  useEffect(() => {
    if (lastDoc.current === doc) return;
    lastDoc.current = doc;
    setOverrides((o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v.seq > settled.current)));
    setAdded((a) => a.filter((x) => Number(x.tempId.slice(4)) > settled.current));
  }, [doc]);

  const Title = level === 2 ? "h2" : "h3";
  // The day and time from the meeting; a preview's planned time, or "when you start".
  const day = doc ? longDay(doc.startedAt, locale) : "";
  const planned = doc?.preview ? (doc.preview.time ? (locale === "sv" ? doc.preview.time.replace(":", ".") : doc.preview.time) : t("atStart")) : null;
  const time = !doc ? "" : (planned ?? `${clockTime(doc.startedAt, locale)}${doc.endedAt ? `–${clockTime(doc.endedAt, locale)}` : ""}`);
  const Item = level === 2 ? "h3" : "h4";

  if (!doc) {
    return (
      <div className={cn("flex min-h-[16rem] flex-col gap-3 px-6 py-5", className)} aria-busy="true">
        <p className="sr-only">{t("loading")}</p>
        <div className="h-4 w-1/3 rounded bg-sunk" />
        <div className="h-3 w-2/3 rounded bg-sunk" />
        <div className="h-3 w-1/2 rounded bg-sunk" />
      </div>
    );
  }

  const apply = (line: DocLine): DocLine | null => {
    const o = overrides[lineFamily(line)];
    if (o?.deleted) return null;
    return o?.patch ? { ...line, ...o.patch } : line;
  };

  async function send(op: LineOp, key: string, optimistic: () => void, rollback: () => void): Promise<boolean> {
    if (!onEdit) return false;
    const n = ++seq.current;
    optimistic();
    setErrors(({ [key]: _gone, ...rest }) => rest);
    let res: EditResult;
    try {
      res = await onEdit(op);
    } catch {
      res = { ok: false, error: "failed" };
    }
    if (res.ok) {
      settled.current = Math.max(settled.current, n);
      return true;
    }
    rollback();
    setErrors((e) => ({ ...e, [key]: t(errorKey(res)!) }));
    return false;
  }

  // Keyed by the task's family: the line under its item and its copy in the tasks section change together.
  const patchLine = (line: DocLine, op: LineOp, patch: Partial<DocLine> | null) => {
    const key = lineFamily(line);
    return send(
      op,
      line.id,
      () => setOverrides((o) => ({ ...o, [key]: patch ? { patch: { ...o[key]?.patch, ...patch }, seq: seq.current } : { deleted: true, seq: seq.current } })),
      () => setOverrides(({ [key]: _gone, ...rest }) => rest),
    );
  };

  const addLine = async (group: DocGroup, kind: LineKind, text: string) => {
    const tempId = `tmp-${seq.current + 1}`;
    const line: DocLine = { id: tempId, kind, text, owner: null, ownerPersonId: null, due: null, dueDate: null, doneWhen: null, done: false, doneBy: null, carried: false, edited: true, docLine: text, copyOf: null };
    return send(
      // Our own id: sent again (a retry), it is the same line, never a second one.
      { op: "add", anchor: group.key, kind, text, id: newLineId() },
      `add:${group.key}`,
      () => setAdded((a) => [...a, { tempId, anchor: group.key, line }]),
      () => setAdded((a) => a.filter((x) => x.tempId !== tempId)),
    );
  };

  const groups = [...doc.groups, ...(doc.tasks ? [doc.tasks] : [])];
  // The notes group shows when it has lines or someone adds one there.
  const shownGroups = groups.filter((g) => g.key !== "notes" || g.lines.length || added.some((a) => a.anchor === "notes"));
  const label = (g: DocGroup, i: number) => g.label ?? (g.key === "tasks" ? t("tasksFallback") : g.key === "notes" ? t("notesFallback") : t("itemFallback", { n: i + 1 }));
  const empty = doc.empty && added.length === 0;

  return (
    <div className={cn("flex flex-col", className)} data-document>
      {header && (
        <div className="flex flex-col gap-1 px-6 pt-5 pb-4">
          {showTitle && doc.title && (
            <Title data-line className="text-lg tracking-[-0.02em] wrap-anywhere">
              {doc.title}
            </Title>
          )}
          {doc.info ? (
            // The format's info table, filled from the meeting; a row with nothing yet is left out (a preview: a bar).
            doc.info.map((row) => {
              const value = row.field === "date" ? day : row.field === "time" ? time : row.field === "attendees" ? doc.attendees.join(", ") : row.value;
              if (!value && !doc.preview) return null;
              return (
                <p key={row.label} className="flex min-h-5 items-center gap-3 text-sm text-ink-2">
                  <span className="w-24 flex-none text-ink-3 wrap-anywhere">{row.label}</span>
                  {value ? <span className="min-w-0 tabular-nums wrap-anywhere">{value}</span> : <Bar width={28} />}
                </p>
              );
            })
          ) : (
            <>
              <p className="text-sm text-ink-2">
                {day} · {time}
              </p>
              {doc.attendees.length > 0 ? (
                <p className="text-sm text-ink-2 wrap-anywhere">{t("attendees", { names: doc.attendees.join(", ") })}</p>
              ) : (
                doc.preview && (
                  <p className="flex min-h-5 items-center gap-1.5 text-sm text-ink-2">
                    {t("attendees", { names: "" }).trim()}
                    <Bar width={28} />
                  </p>
                )
              )}
            </>
          )}
          {doc.fixed?.before.map((text, i) => (
            <p key={i} className="text-sm text-ink-3 wrap-anywhere">
              {text}
            </p>
          ))}
        </div>
      )}
      {empty && <p className="px-6 pb-4 text-sm text-ink-3">{live ? t("emptyLive") : t("empty")}</p>}
      {doc.agendaHeading && (
        <p data-line className="px-6 pb-2 text-sm font-medium text-ink-3 wrap-anywhere">
          {doc.agendaHeading}
        </p>
      )}
      {shownGroups.map((g, i) => {
        const lines = g.lines.map(apply).filter((l): l is DocLine => l !== null);
        const extra = added.filter((a) => a.anchor === g.key).map((a) => a.line);
        const name = label(g, i);
        const headingId = `${uid}-${g.key}`;
        return (
          // A plain block, not a region: the page's own card is the landmark (and a group named like it,
          // "Anteckningar", must never be a second one). The list is named by the heading.
          <div key={g.key} className={cn("group/section border-t border-line px-6 py-4", g.key === "tasks" && "bg-[color-mix(in_srgb,var(--sunk)_55%,transparent)]")}>
            {g.skeleton ? (
              // A heading still to come (a preview's talking point): a stronger bar where its words will be.
              <p id={headingId} aria-hidden="true" className="flex h-5 items-center">
                <span className="inline-block h-2 rounded-full bg-ink/25" style={{ width: `${g.skeleton}%` }} />
              </p>
            ) : (
              <Item id={headingId} data-line className="text-sm font-semibold wrap-anywhere">
                {name}
              </Item>
            )}
            {/* Prepared with the agenda (Förbered möte, 0096): the preparer's words, quiet, never a line. */}
            {g.note && <p className="mt-1 text-sm whitespace-pre-line text-ink-3 wrap-anywhere">{g.note}</p>}
            <ul aria-labelledby={g.skeleton ? undefined : headingId} aria-hidden={g.skeleton ? true : undefined} className="mt-2 flex flex-col">
              <Presence>
                {[...lines, ...extra].map((line) => (
                  <PresenceLi key={line.id} className="group/line" aria-hidden={line.skeleton != null || undefined}>
                    <Line
                      line={line}
                      people={people}
                      editable={Boolean(onEdit) && !line.id.startsWith("tmp-")}
                      editing={editing === line.id}
                      onEditStart={() => {
                        setAdding(null);
                        setEditing(line.id);
                      }}
                      onEditEnd={() => setEditing(null)}
                      onPatch={(op, patch) => patchLine(line, op, patch)}
                      error={errors[line.id]}
                      saidAtMs={moments?.[line.id]}
                      tickable={!untickable?.includes(line.id)}
                    />
                  </PresenceLi>
                ))}
              </Presence>
            </ul>
            {onEdit && (
              <AddLine
                group={g}
                name={name}
                open={adding === g.key}
                onOpen={() => {
                  setEditing(null);
                  setAdding(g.key);
                }}
                onClose={() => setAdding(null)}
                onAdd={(kind, text) => addLine(g, kind, text)}
                error={errors[`add:${g.key}`]}
              />
            )}
          </div>
        );
      })}
      {/* The template's own closing wording and signature lines, as the org wrote them (0093). */}
      {doc.fixed && (doc.fixed.after.length > 0 || doc.fixed.signatures.length > 0) && (
        <div className="flex flex-col gap-1 border-t border-line px-6 py-4 text-sm text-ink-3">
          {doc.fixed.after.map((text, i) => (
            <p key={`a${i}`} className="wrap-anywhere">
              {text}
            </p>
          ))}
          {doc.fixed.signatures.map((role) => (
            <p key={role} className="mt-2 flex items-end gap-3">
              <span className="flex-none">{role}</span>
              <span aria-hidden="true" className="mb-1 h-px w-40 max-w-full bg-line" />
            </p>
          ))}
        </div>
      )}
    </div>
  );
}

/** One line: – fact, ✓ decision (bold), ☐ task ("Namn: text (när)"). Click (or Enter) to change it. */
function Line({
  line,
  people,
  editable,
  editing,
  onEditStart,
  onEditEnd,
  onPatch,
  error,
  saidAtMs,
  tickable = true,
}: {
  line: DocLine;
  people: DocumentPerson[];
  editable: boolean;
  editing: boolean;
  onEditStart: () => void;
  onEditEnd: () => void;
  onPatch: (op: LineOp, patch: Partial<DocLine> | null) => Promise<boolean>;
  error?: string;
  saidAtMs?: number;
  tickable?: boolean;
}) {
  const t = useTranslations("document");
  // Back from the editor: focus returns to the line (keyboard users keep their place).
  const button = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(editing);
  useEffect(() => {
    if (wasEditing.current && !editing) button.current?.focus();
    wasEditing.current = editing;
  }, [editing]);
  const body = (
    <>
      {line.kind === "task" && line.owner && <span className="font-medium">{line.owner}: </span>}
      <span>{line.text}</span>
      {line.kind === "task" && line.due && (
        <span className="text-ink-2">
          {" "}
          ({line.due})
        </span>
      )}
      {line.kind === "task" && line.done && line.doneBy && (
        // Who ticked it, quietly (never struck through with the line).
        <span className="inline-block text-sm text-ink-3 [text-decoration:none]"> {t("doneBy", { name: line.doneBy })}</span>
      )}
    </>
  );
  // The button's name, said as one phrase: "<Vem>: <text> (<när>), Ändra". Explicit, so no stray
  // whitespace from a hidden span ends up before the comma.
  const spoken =
    (line.kind === "task" && line.owner ? `${line.owner}: ` : "") +
    line.text +
    (line.kind === "task" && line.due ? ` (${line.due})` : "") +
    (line.kind === "task" && line.done && line.doneBy ? ` ${t("doneBy", { name: line.doneBy })}` : "");
  const mark =
    line.kind === "decision" ? (
      <span aria-hidden="true" className="w-5 flex-none text-green">
        ✓
      </span>
    ) : line.kind === "fact" ? (
      <span aria-hidden="true" className="w-5 flex-none text-ink-3">
        –
      </span>
    ) : null;

  if (editing) {
    return <LineEditor line={line} people={people} onDone={onEditEnd} onPatch={onPatch} />;
  }
  if (line.skeleton != null) {
    // A preview's line still to come: its mark, and a quiet bar where its words will be.
    return (
      <div aria-hidden="true" className="flex items-start gap-x-1 py-1 text-[0.9375rem] leading-6">
        {line.kind === "task" ? <TaskBox line={line} editable={false} onToggle={() => {}} /> : mark}
        <span className="flex h-6 min-w-0 flex-1 items-center">
          <Bar width={line.skeleton} />
        </span>
      </div>
    );
  }
  return (
    <div className="flex flex-col">
      <div className={cn("flex flex-wrap items-start gap-x-1 py-1 text-[0.9375rem] leading-6", line.kind === "decision" && "font-semibold")}>
        {line.kind === "task" ? (
          <TaskBox line={line} editable={editable && tickable} onToggle={(done) => onPatch({ op: "done", id: line.id, done }, { done })} />
        ) : (
          mark
        )}
        <span className="sr-only">{line.kind === "decision" ? t("decision") : line.kind === "task" ? (line.done ? t("taskDone") : t("task")) : ""}</span>
        {editable ? (
          <button
            ref={button}
            type="button"
            onClick={onEditStart}
            aria-label={`${spoken}, ${t("edit")}`}
            className={cn(
              "-mx-1 min-w-0 flex-1 cursor-text rounded-sm px-1 text-left wrap-anywhere transition-colors duration-150 hover:bg-sunk",
              line.done && "text-ink-3 line-through decoration-ink-3",
            )}
          >
            {body}
          </button>
        ) : (
          <span className={cn("min-w-0 flex-1 wrap-anywhere", line.done && "text-ink-3 line-through decoration-ink-3")}>{body}</span>
        )}
        {saidAtMs != null && (
          // The line's own action. A phone: on a row of its own under the words (never squeezing them).
          <span className="flex-none max-sm:basis-full max-sm:pl-5">
            <MomentLink itemId={line.id} saidAtMs={saidAtMs} reveal className="max-sm:-ml-1.5" />
          </span>
        )}
      </div>
      {error && (
        <p role="alert" className="pl-6 text-sm text-red">
          {error}
        </p>
      )}
    </div>
  );
}

/** ☐ / ☑: a real checkbox for a person who may edit, a mark with words for everyone else. */
function TaskBox({ line, editable, onToggle }: { line: DocLine; editable: boolean; onToggle: (done: boolean) => void }) {
  const t = useTranslations("document");
  const box = (
    <span
      aria-hidden="true"
      className={cn(
        "mt-[0.2rem] grid size-[1.125rem] place-items-center rounded-[5px] shadow-[inset_0_0_0_1.5px_var(--ink-3)] transition-[background-color,box-shadow] duration-150",
        line.done && "bg-green text-on-ink shadow-none",
      )}
    >
      {line.done && <IconCheck size={13} />}
    </span>
  );
  if (!editable) return <span className="flex w-5 flex-none">{box}</span>;
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={line.done}
      aria-label={t("tick", { text: line.text })}
      onClick={() => onToggle(!line.done)}
      className="-my-1 -ml-1.5 flex size-8 flex-none items-start justify-center pt-1 transition-transform duration-150 active:scale-90 motion-reduce:active:scale-100"
    >
      {box}
    </button>
  );
}

/** The line in place: its words, and for a task who and when; Enter saves, Escape leaves it as it was. */
function LineEditor({ line, people, onDone, onPatch }: { line: DocLine; people: DocumentPerson[]; onDone: () => void; onPatch: (op: LineOp, patch: Partial<DocLine> | null) => Promise<boolean> }) {
  const t = useTranslations("document");
  const id = useId();
  const [text, setText] = useState(line.text);
  const [owner, setOwner] = useState(line.ownerPersonId ?? "");
  const [due, setDue] = useState(line.dueDate ?? "");
  const [busy, setBusy] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);

  async function save() {
    const ops: [LineOp, Partial<DocLine>][] = [];
    const words = text.replace(/\s+/g, " ").trim();
    if (words && words !== line.text) ops.push([{ op: "text", id: line.id, text: words }, { text: words }]);
    if (line.kind === "task" && owner !== (line.ownerPersonId ?? "")) {
      const person = people.find((p) => p.id === owner) ?? null;
      ops.push([{ op: "owner", id: line.id, personId: person?.id ?? null }, { owner: person?.name ?? null, ownerPersonId: person?.id ?? null }]);
    }
    if (line.kind === "task" && due !== (line.dueDate ?? "")) ops.push([{ op: "due", id: line.id, date: due || null }, { dueDate: due || null, due: due ? shortDue(due) : null }]);
    setBusy(true);
    onDone();
    for (const [op, patch] of ops) if (!(await onPatch(op, patch))) break;
    setBusy(false);
  }

  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onDone();
    } else if (e.key === "Enter" && !e.shiftKey && e.target instanceof HTMLTextAreaElement) {
      e.preventDefault();
      void save();
    }
  };

  return (
    <div className="-mx-3 my-1 flex flex-col gap-2 rounded-md bg-sunk px-3 py-2" onKeyDown={onKey}>
      <label htmlFor={`${id}-text`} className="sr-only">
        {t("text")}
      </label>
      <AutoArea id={`${id}-text`} ref={area} value={text} onChange={setText} bold={line.kind === "decision"} />
      {line.kind === "task" && (
        <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
          <label className="flex items-center gap-2">
            <span className="text-ink-2">{t("owner")}</span>
            <select value={owner} onChange={(e) => setOwner(e.target.value)} className="min-h-9 rounded-md bg-surface px-2 text-sm">
              <option value="">{t("nobody")}</option>
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2">
            <span className="text-ink-2">{t("due")}</span>
            <input type="date" value={due} onChange={(e) => setDue(e.target.value)} className="min-h-9 rounded-md bg-surface px-2 text-sm" />
          </label>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="primary" onClick={() => void save()} disabled={busy || !text.trim()}>
          {busy ? t("saving") : t("save")}
        </Button>
        <Button size="sm" variant="ghost" onClick={onDone}>
          {t("cancel")}
        </Button>
        <Button
          size="sm"
          variant="danger-ghost"
          className="ml-auto"
          aria-label={t("deleteLine")}
          onClick={() => {
            onDone();
            void onPatch({ op: "delete", id: line.id }, null);
          }}
        >
          <IconTrash size={16} aria-hidden="true" />
          <span className="max-sm:sr-only">{t("delete")}</span>
        </Button>
      </div>
    </div>
  );
}

/** "+ Lägg till" under a group: a fact, a decision or a task, then Enter. */
function AddLine({
  group,
  name,
  open,
  onOpen,
  onClose,
  onAdd,
  error,
}: {
  group: DocGroup;
  name: string;
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  onAdd: (kind: LineKind, text: string) => Promise<boolean>;
  error?: string;
}) {
  const t = useTranslations("document");
  const id = useId();
  const kinds: LineKind[] = group.key === "tasks" ? ["task"] : ["fact", "decision", "task"];
  const [kind, setKind] = useState<LineKind>(kinds[0]);
  const [text, setText] = useState("");
  const area = useRef<HTMLTextAreaElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (open) area.current?.focus();
  }, [open]);

  const close = () => {
    onClose();
    setText("");
    requestAnimationFrame(() => opener.current?.focus());
  };
  const submit = () => {
    const words = text.replace(/\s+/g, " ").trim();
    if (!words) return;
    setText("");
    void onAdd(kind, words);
    area.current?.focus();
  };

  return (
    <div className="mt-1">
      {open ? (
        <div
          className="-mx-3 flex flex-col gap-2 rounded-md bg-sunk px-3 py-2"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              close();
            } else if (e.key === "Enter" && !e.shiftKey && e.target instanceof HTMLTextAreaElement) {
              e.preventDefault();
              submit();
            }
          }}
        >
          {kinds.length > 1 && (
            <div role="group" aria-label={t("kind")} className="flex gap-1">
              {kinds.map((k) => (
                <button
                  key={k}
                  type="button"
                  aria-pressed={kind === k}
                  onClick={() => setKind(k)}
                  className={cn(
                    "min-h-8 rounded-md px-2.5 text-sm transition-colors duration-150",
                    kind === k ? "bg-surface font-semibold text-ink shadow-[0_1px_2px_rgb(0_0_0/0.08)]" : "text-ink-2 hover:text-ink",
                  )}
                >
                  {k === "fact" ? t("kindFact") : k === "decision" ? t("kindDecision") : t("kindTask")}
                </button>
              ))}
            </div>
          )}
          <label htmlFor={`${id}-new`} className="sr-only">
            {t("addUnder", { item: name })}
          </label>
          <AutoArea id={`${id}-new`} ref={area} value={text} onChange={setText} bold={kind === "decision"} />
          <div className="flex gap-2">
            <Button size="sm" variant="primary" onClick={submit} disabled={!text.trim()}>
              {t("add")}
            </Button>
            <Button size="sm" variant="ghost" onClick={close}>
              {t("cancel")}
            </Button>
          </div>
        </div>
      ) : (
        <button
          ref={opener}
          type="button"
          onClick={onOpen}
          aria-label={t("addUnder", { item: name })}
          className={cn(
            "-ml-1.5 inline-flex min-h-8 items-center gap-1 rounded-md px-1.5 text-sm text-ink-3 transition-[color,background-color,opacity] duration-150 hover:bg-sunk hover:text-ink",
            // A mouse: only on the section's hover or focus (no "Lägg till" under every item). Touch: always, quiet.
            "pointer-fine:opacity-0 pointer-fine:group-hover/section:opacity-100 pointer-fine:group-focus-within/section:opacity-100",
          )}
        >
          <IconPlus size={14} aria-hidden="true" />
          {t("add")}
        </button>
      )}
      {error && (
        <p role="alert" className="text-sm text-red">
          {error}
        </p>
      )}
    </div>
  );
}

/** A one-line text area that grows with its words (no scroll bar, no jump). */
function AutoArea({ id, value, onChange, bold, ref }: { id: string; value: string; onChange: (v: string) => void; bold?: boolean; ref: React.Ref<HTMLTextAreaElement> }) {
  return (
    <textarea
      id={id}
      ref={ref}
      rows={1}
      value={value}
      maxLength={MAX_LINE}
      onChange={(e) => onChange(e.target.value.replace(/\n/g, " "))}
      className={cn(
        "field-sizing-content min-h-9 w-full resize-none rounded-md bg-surface px-2 py-1.5 text-[0.9375rem] leading-6 text-ink placeholder:text-ink-3",
        bold && "font-semibold",
      )}
    />
  );
}


/** A quiet line of words still to come (a preview). */
function Bar({ width }: { width: number }) {
  return <span aria-hidden="true" className="inline-block h-1.5 rounded-full bg-ink/10" style={{ width: `${width}%` }} />;
}
