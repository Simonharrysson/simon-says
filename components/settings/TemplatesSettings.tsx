"use client";

import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useId, useRef, useState, type DragEvent } from "react";
import { Presence, PresenceLi } from "@/components/motion/Presence";
import { Banner } from "@/components/ui/Banner";
import { Button } from "@/components/ui/button";
import { ConfirmAction } from "@/components/ui/ConfirmAction";
import { IconDoc, IconTrash, IconUpload } from "@/components/ui/icons";
import { Input } from "@/components/ui/input";
import { DocPage } from "@/components/views/StartPreview";
import type { MeetingDocument as MeetingDocumentModel } from "@/lib/document/model";
import { isAutoTemplateName } from "@/lib/templates/naming";
import { cn } from "@/lib/utils";

// Settings → Möten → Mallar (templates by upload, 0093): the org's templates, one uploaded protocol
// each, with upload, rename, the kept file (admins: a 60 s signed link) and delete. Admins only
// (the settings tab is). The list animates rows in and out; nothing jumps. A template still under
// the name the app gave it ("Ert format 2") asks, gently, for the org's own name, inline.

export interface TemplateItem {
  id: string;
  name: string;
  fileKind: "pdf" | "docx" | "txt" | "md" | null;
  createdAt: string;
  /** What tells it apart ("Agenda: Godkänn dagordning, Övrigt · numrerad"), lib/templates/naming.ts. */
  description?: string;
}

const ACCEPT = ".docx,.pdf,.txt,.md,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/markdown";

/** What the learn step proposes (nothing saved yet): the format, its page, and how to save it. */
interface Proposal {
  templateId: string;
  kind: string;
  name: string;
  /** The page it makes, as the meeting's document draws it (previewDocument). */
  doc: MeetingDocumentModel;
}

type Phase =
  | { s: "idle" }
  | { s: "uploading" }
  | { s: "learning" }
  | { s: "review"; proposal: Proposal; saving?: boolean }
  | { s: "error"; message: string }
  | { s: "added"; name: string };

export function TemplatesSettings({ orgId, templates }: { orgId: string; templates: TemplateItem[] }) {
  const t = useTranslations("formats.templates");
  const common = useTranslations("common");
  const locale = useLocale();
  const router = useRouter();
  const inputId = useId();
  const [list, setList] = useState(templates);
  const [phase, setPhase] = useState<Phase>({ s: "idle" });
  const [over, setOver] = useState(false);
  const busy = phase.s === "uploading" || phase.s === "learning" || phase.s === "review";
  const base = `/api/orgs/${orgId}/templates`;

  const post = async (body: unknown) => {
    const res = await fetch(base, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { ok: res.ok, json: (await res.json().catch(() => ({}))) as Record<string, unknown> };
  };

  const upload = async (file: File | undefined) => {
    if (!file || busy) return;
    setPhase({ s: "uploading" });
    try {
      const start = await post({ action: "start", name: file.name, size: file.size });
      if (!start.ok) throw new Error(String(start.json.message ?? t("failed")));
      const put = await fetch(String(start.json.uploadUrl), { method: "PUT", headers: { "content-type": String(start.json.contentType), "x-upsert": "false" }, body: file });
      if (!put.ok) throw new Error(t("failed"));
      setPhase({ s: "learning" });
      const learn = await post({ action: "learn", templateId: start.json.templateId, kind: start.json.kind });
      if (!learn.ok) throw new Error(String(learn.json.message ?? t("failed")));
      // Nothing is saved yet: the admin sees the page first.
      const p = learn.json.proposal as Omit<Proposal, "templateId" | "kind">;
      setPhase({ s: "review", proposal: { ...p, templateId: String(start.json.templateId), kind: String(start.json.kind) } });
    } catch (err) {
      setPhase({ s: "error", message: (err as Error).message || t("failed") });
    }
  };

  const save = async (p: Proposal) => {
    setPhase({ s: "review", proposal: p, saving: true });
    // Only the draft's id and the name: the server saves what it learned, nothing from here.
    const res = await post({ action: "save", templateId: p.templateId, name: p.name });
    if (!res.ok) return setPhase({ s: "error", message: String(res.json.message ?? t("failed")) });
    const tpl = res.json.template as { id: string; name: string };
    setList((l) => [{ id: tpl.id, name: tpl.name, fileKind: p.kind as TemplateItem["fileKind"], createdAt: new Date().toISOString() }, ...l]);
    setPhase({ s: "added", name: tpl.name });
    // The start card lists it now too.
    router.refresh();
  };

  const discard = async (p: Proposal) => {
    setPhase({ s: "idle" });
    await post({ action: "discard", templateId: p.templateId, kind: p.kind }).catch(() => null);
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    void upload(e.dataTransfer.files[0]);
  };

  const date = (iso: string) =>
    new Intl.DateTimeFormat(locale === "sv" ? "sv-SE" : "en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Europe/Stockholm" }).format(new Date(iso));

  return (
    <div className="flex flex-col gap-5">
      <div className="flex max-w-[68ch] flex-col gap-1 text-sm text-ink-2">
        <p>{t("intro")}</p>
        <p className="text-ink-3">{t("builtIns")}</p>
      </div>
      <label
        htmlFor={inputId}
        onDragOver={(e) => {
          e.preventDefault();
          if (!busy) setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
        className={cn(
          "flex min-h-24 cursor-pointer flex-col items-center justify-center gap-1.5 rounded-lg bg-sunk px-6 py-5 text-center transition-colors duration-150 ease-out hover:bg-[color-mix(in_srgb,var(--ink)_8%,var(--surface))] focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[var(--ring)] active:scale-[0.995] motion-reduce:active:scale-100",
          over && "bg-blue-wash",
          busy && "pointer-events-none opacity-60",
        )}
      >
        <IconUpload size={20} className="text-ink-2" />
        <span className="font-medium">{t("pick")}</span>
        {/* The progress takes the hint's place: nothing below moves. */}
        <span className="text-sm text-ink-3" role="status" aria-live="polite">
          {phase.s === "uploading" ? t("uploading") : phase.s === "learning" ? t("learning") : phase.s === "added" ? t("added", { name: phase.name }) : t("kinds")}
        </span>
        <input
          id={inputId}
          type="file"
          accept={ACCEPT}
          className="sr-only"
          disabled={busy}
          onChange={(e) => {
            void upload(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
      </label>
      {phase.s === "review" && (
        // One light step: the page the template makes, then save or not. Members see nothing until saved.
        <div className="flex animate-panel-in flex-col gap-3" role="group" aria-label={t("reviewLabel", { name: phase.proposal.name })}>
          <p className="text-sm font-medium">{t("reviewTitle", { name: phase.proposal.name })}</p>
          <label className="flex max-w-xs flex-col gap-1 text-sm">
            <span className="text-ink-2">{t("nameLabel")}</span>
            <Input
              value={phase.proposal.name}
              maxLength={60}
              disabled={phase.saving}
              onChange={(e) => {
                const name = e.target.value;
                setPhase((ph) => (ph.s === "review" ? { ...ph, proposal: { ...ph.proposal, name } } : ph));
              }}
            />
          </label>
          <DocPage doc={phase.proposal.doc} animate={false} label={t("reviewLabel", { name: phase.proposal.name })} />
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary" loading={phase.saving} onClick={() => void save(phase.proposal)}>
              {t("saveTemplate")}
            </Button>
            <Button variant="ghost" disabled={phase.saving} onClick={() => void discard(phase.proposal)}>
              {common("cancel")}
            </Button>
          </div>
        </div>
      )}
      {phase.s === "error" && (
        <Banner tone="warning" live>
          {phase.message}
        </Banner>
      )}
      {list.length === 0 && <p className="text-sm text-ink-3">{t("empty")}</p>}
      {/* Always mounted, so the first row animates in and the last one out. */}
      <ul aria-label={t("listLabel")} className="flex flex-col divide-y divide-line empty:hidden">
        <Presence>
          {list.map((tpl) => (
            <PresenceLi key={tpl.id}>
              <TemplateRow
                tpl={tpl}
                base={base}
                meta={tpl.fileKind ? t("meta", { kind: t(`kinds_${tpl.fileKind}`), date: date(tpl.createdAt) }) : t("metaNoFile", { date: date(tpl.createdAt) })}
                onRenamed={(name) => {
                  setList((l) => l.map((x) => (x.id === tpl.id ? { ...x, name } : x)));
                  router.refresh();
                }}
                onDeleted={() => {
                  setList((l) => l.filter((x) => x.id !== tpl.id));
                  router.refresh();
                }}
                cancelLabel={common("cancel")}
              />
            </PresenceLi>
          ))}
        </Presence>
      </ul>
      <p className="text-xs text-ink-3">{t("privacy")}</p>
    </div>
  );
}

function TemplateRow({
  tpl,
  base,
  meta,
  onRenamed,
  onDeleted,
  cancelLabel,
}: {
  tpl: TemplateItem;
  base: string;
  meta: string;
  onRenamed: (name: string) => void;
  onDeleted: () => void;
  cancelLabel: string;
}) {
  const t = useTranslations("formats.templates");
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(tpl.name);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const renameRef = useRef<HTMLButtonElement>(null);
  const inputId = useId();

  /** PATCH the name; true when saved (the error, if any, is shown where the name was typed). */
  const rename = async (raw: string, input: HTMLInputElement | null): Promise<boolean> => {
    const name = raw.replace(/\s+/g, " ").trim();
    setSaving(true);
    setError(null);
    const res = await fetch(`${base}/${tpl.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) }).catch(() => null);
    const json = ((await res?.json().catch(() => ({}))) ?? {}) as { message?: string };
    setSaving(false);
    if (!res?.ok) {
      setError(json.message ?? t("failed"));
      input?.focus();
      return false;
    }
    setValue(name);
    onRenamed(name);
    return true;
  };
  const save = async () => {
    if (value.replace(/\s+/g, " ").trim() === tpl.name) return close();
    if (await rename(value, inputRef.current)) close();
  };

  // The gentle prompt: only while the name is still the app's; it goes once the org named it.
  const auto = isAutoTemplateName(tpl.name);
  const [draft, setDraft] = useState("");
  const promptRef = useRef<HTMLInputElement>(null);
  const promptId = useId();
  const nameIt = async () => {
    if (!draft.trim()) return promptRef.current?.focus();
    if (await rename(draft, promptRef.current)) {
      setDraft("");
      // The prompt goes with the automatic name: focus stays on the row.
      requestAnimationFrame(() => renameRef.current?.focus());
    }
  };
  const close = () => {
    setEditing(false);
    setError(null);
    requestAnimationFrame(() => renameRef.current?.focus());
  };

  const [deleteError, setDeleteError] = useState<string | null>(null);
  const remove = async () => {
    setDeleteError(null);
    const res = await fetch(`${base}/${tpl.id}`, { method: "DELETE" }).catch(() => null);
    if (res && (res.ok || res.status === 404)) return onDeleted();
    const json = ((await res?.json().catch(() => ({}))) ?? {}) as { message?: string };
    setDeleteError(json.message ?? t("deleteFailed"));
  };

  return (
    <div className="flex flex-col gap-2 py-3">
      <div className="flex flex-wrap items-center gap-3">
        <span className="grid size-9 flex-none place-items-center rounded-md bg-sunk text-ink-2" aria-hidden="true">
          <IconDoc size={18} />
        </span>
        {editing ? (
          <form
            className="flex min-w-0 flex-1 flex-wrap items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <label htmlFor={inputId} className="sr-only">
              {t("renameLabel", { name: tpl.name })}
            </label>
            <Input
              ref={inputRef}
              id={inputId}
              value={value}
              maxLength={60}
              autoFocus
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `${inputId}-error` : undefined}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setValue(tpl.name);
                  close();
                }
              }}
              className="min-w-0 flex-1 sm:max-w-xs"
            />
            <Button type="submit" variant="primary" size="sm" loading={saving}>
              {t("save")}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setValue(tpl.name);
                close();
              }}
            >
              {cancelLabel}
            </Button>
            {error && (
              <p id={`${inputId}-error`} className="w-full text-sm text-red" role="alert">
                {error}
              </p>
            )}
          </form>
        ) : (
          <>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="font-medium wrap-anywhere">{tpl.name}</span>
              <span className="text-xs text-ink-3">{meta}</span>
              {tpl.description && <span className="text-xs text-ink-3 wrap-anywhere">{tpl.description}</span>}
            </span>
            <span className="flex flex-none flex-wrap items-center gap-1">
              {tpl.fileKind && (
                <a href={`${base}/${tpl.id}`} className="inline-flex min-h-8 items-center rounded-md px-2 text-sm text-ink-2 no-underline hover:bg-sunk hover:text-ink hover:no-underline" aria-label={t("viewLabel", { name: tpl.name })}>
                  {t("view")}
                </a>
              )}
              <Button ref={renameRef} variant="ghost" size="sm" aria-label={t("renameLabel", { name: tpl.name })} onClick={() => setEditing(true)}>
                {t("rename")}
              </Button>
              <ConfirmAction
                action={remove}
                hidden={{}}
                trigger={t("delete")}
                triggerVariant="danger-ghost"
                triggerIcon={<IconTrash size={16} />}
                title={t("deleteTitle", { name: tpl.name })}
                description={t("deleteText")}
                confirmLabel={t("delete")}
                pendingLabel={t("deleting")}
              >
                {/* A failed delete keeps the dialog open and says so in it. */}
                {deleteError && (
                  <p className="text-sm text-red" role="alert">
                    {deleteError}
                  </p>
                )}
              </ConfirmAction>
            </span>
          </>
        )}
      </div>
      {auto && !editing && (
        // A tint, no border (the panel is the card). Typed here, saved as a rename.
        <form
          className="flex animate-panel-in flex-col gap-2 rounded-md bg-blue-wash px-3 py-2.5 sm:ml-12 sm:flex-row sm:flex-wrap sm:items-center"
          onSubmit={(e) => {
            e.preventDefault();
            void nameIt();
          }}
        >
          <label htmlFor={promptId} className="text-sm font-medium sm:flex-none">
            {t("namePrompt")}
          </label>
          <Input
            ref={promptRef}
            id={promptId}
            value={draft}
            maxLength={60}
            placeholder={t("namePlaceholder")}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? `${promptId}-error` : undefined}
            onChange={(e) => setDraft(e.target.value)}
            className="min-w-0 flex-1 bg-surface sm:max-w-xs"
          />
          <Button type="submit" variant="primary" size="sm" loading={saving} className="sm:flex-none">
            {t("save")}
          </Button>
          {error && (
            <p id={`${promptId}-error`} className="w-full text-sm text-red" role="alert">
              {error}
            </p>
          )}
        </form>
      )}
    </div>
  );
}
