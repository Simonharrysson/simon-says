"use client";

import { useId, useRef, useState, type DragEvent } from "react";
import { useTranslations } from "next-intl";
import { Banner } from "@/components/ui/Banner";
import { Button, Spinner } from "@/components/ui/button";
import { IconCheck, IconDoc, IconUpload, IconX } from "@/components/ui/icons";
import { Presence, PresenceLi } from "@/components/motion/Presence";
import { cn } from "@/lib/utils";
import { defaultAudience, type ImportAudience } from "@/lib/history/audience";
import { AudiencePicker } from "./AudiencePicker";
import { PrivacyNote, type ImportResult } from "./HistoryImport";

// "Läs in gamla protokoll" from files (0074): PDF, Word (.docx) or text, up to 20 files of at most
// 10 MB. No Google account needed. Each file goes straight to private storage (a signed upload
// URL the server makes as the admin), is read back and split into meetings on the server, and
// each meeting is read by Claude, one request at a time, so every row says where it is. Then the
// caller proposes goals, exactly as after a Drive import.

const MAX_FILES = 20;
const MAX_BYTES = 10 * 1024 * 1024;
const ACCEPT = ".pdf,.docx,.txt,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain";

type RowState =
  | { s: "queued" }
  | { s: "uploading" }
  | { s: "reading" }
  | { s: "importing"; done: number; total: number }
  | { s: "done"; meetings: number; decisions: number; tasks: number; failed: number }
  | { s: "error"; message: string };

interface Row {
  key: string;
  file: File;
  state: RowState;
}

const okName = (n: string) => /\.(pdf|docx|txt)$/i.test(n);
const isoDay = (ms: number) => (Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString().slice(0, 10) : undefined);

export function ProtocolUpload({
  orgId,
  tree,
  onDone,
  onCancel,
  cancelLabel,
}: {
  orgId: string;
  /** The org uses the tree: the import starts on "Bara jag" (0082). */
  tree: boolean;
  onDone: (r: ImportResult) => void;
  onCancel?: () => void;
  cancelLabel?: string;
}) {
  const t = useTranslations("history.upload");
  const [audience, setAudience] = useState<ImportAudience>(() => defaultAudience(tree));
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [over, setOver] = useState(false);
  const [stopped, setStopped] = useState<string | null>(null);

  const set = (key: string, state: RowState) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, state } : r)));

  const add = (list: FileList | File[] | null) => {
    if (!list) return;
    const files = [...list];
    const skipped: string[] = [];
    const fresh: Row[] = [];
    for (const f of files) {
      if (!okName(f.name)) skipped.push(t("skipType", { name: f.name }));
      else if (f.size > MAX_BYTES) skipped.push(t("skipSize", { name: f.name }));
      else if (f.size === 0) skipped.push(t("skipEmpty", { name: f.name }));
      else fresh.push({ key: `${f.name}:${f.size}:${f.lastModified}:${Math.random().toString(36).slice(2, 8)}`, file: f, state: { s: "queued" } });
    }
    const room = Math.max(0, MAX_FILES - rows.length);
    if (fresh.length > room) skipped.push(t("skipMany", { max: MAX_FILES }));
    setRows((rs) => [...rs, ...fresh.slice(0, room)]);
    setNotice(skipped.length ? skipped.join(" ") : null);
  };

  const api = async (body: Record<string, unknown>, method: "POST" | "DELETE" = "POST") => {
    const res = await fetch(`/api/orgs/${orgId}/history/upload`, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    return { ok: res.ok, status: res.status, json: json ?? {} };
  };

  const run = async () => {
    setRunning(true);
    setStopped(null);
    let imported = 0;
    let failed = 0;
    let stop: string | null = null;
    for (const row of rows) {
      if (row.state.s !== "queued") continue;
      if (stop) break;
      const { file, key } = row;
      const modified = isoDay(file.lastModified);
      let path: string | null = null;
      try {
        set(key, { s: "uploading" });
        const start = await api({ action: "start", name: file.name, size: file.size });
        if (!start.ok) throw new Error(String(start.json.message ?? t("failed")));
        path = String(start.json.path);
        const put = await fetch(String(start.json.uploadUrl), { method: "PUT", headers: { "content-type": String(start.json.contentType), "x-upsert": "false" }, body: file });
        if (!put.ok) throw new Error(t("uploadFailed"));

        set(key, { s: "reading" });
        const read = await api({ action: "read", path, name: file.name, modified });
        if (!read.ok) {
          path = null; // the server removed it
          throw new Error(String(read.json.message ?? t("failed")));
        }
        const meetings = (read.json.meetings as unknown[]) ?? [];
        const total = meetings.length;
        let decisions = 0;
        let tasks = 0;
        let bad = 0;
        for (let i = 0; i < total; i++) {
          set(key, { s: "importing", done: i + 1, total });
          const res = await api({ action: "import", path, name: file.name, modified, section: i, sections: total, audience });
          if (res.ok) {
            decisions += Number(res.json.decisions ?? 0);
            tasks += Number(res.json.tasks ?? 0);
            imported++;
            continue;
          }
          const code = String(res.json.error ?? "");
          // The daily limit, the spend gate or a busy Claude: stop here, keep what is in.
          if (code === "rate_limited" || code === "spend" || code === "busy") {
            stop = String(res.json.message ?? t("failed"));
            bad += total - i;
            break;
          }
          if (code.startsWith("upload_")) {
            path = null;
            throw new Error(String(res.json.message ?? t("failed")));
          }
          bad++;
        }
        failed += bad;
        set(key, { s: "done", meetings: total - bad, decisions, tasks, failed: bad });
      } catch (err) {
        failed++;
        set(key, { s: "error", message: (err as Error).message || t("failed") });
      } finally {
        // Done or given up: the file is not kept (the server already removed it after its last meeting).
        if (path) await api({ path }, "DELETE").catch(() => null);
      }
    }
    setRunning(false);
    setStopped(stop);
    onDone({ imported, failed, stopped: stop, audience });
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    if (!running) add(e.dataTransfer.files);
  };
  const queued = rows.filter((r) => r.state.s === "queued").length;

  return (
    <div className="flex flex-col gap-5">
      <p className="max-w-[68ch] text-ink-2">{t("intro", { max: MAX_FILES })}</p>
      <label
        htmlFor={inputId}
        onDragOver={(e) => {
          e.preventDefault();
          if (!running) setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
        className={cn(
          "flex min-h-28 cursor-pointer flex-col items-center justify-center gap-2 rounded-lg bg-sunk px-6 py-6 text-center transition-colors duration-150 ease-out hover:bg-[color-mix(in_srgb,var(--ink)_8%,var(--surface))] focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[var(--ring)]",
          over && "bg-blue-wash",
          running && "pointer-events-none opacity-60",
        )}
      >
        <IconUpload size={22} className="text-ink-2" />
        <span className="font-medium">{t("pick")}</span>
        <span className="text-sm text-ink-3">{t("kinds")}</span>
        <input
          ref={input}
          id={inputId}
          type="file"
          multiple
          accept={ACCEPT}
          className="sr-only"
          disabled={running}
          onChange={(e) => {
            add(e.target.files);
            e.target.value = "";
          }}
        />
      </label>
      {notice && (
        <Banner tone="warning" live>
          {notice}
        </Banner>
      )}
      {rows.length > 0 && (
        <ul aria-label={t("listLabel")} className="flex flex-col divide-y divide-line" aria-live="polite">
          <Presence>
            {rows.map((r) => (
              <PresenceLi key={r.key}>
                <div className="flex items-center gap-3 py-3">
                  <span className="grid size-9 flex-none place-items-center rounded-md bg-sunk text-ink-2" aria-hidden="true">
                    <IconDoc size={18} />
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate font-medium">{r.file.name}</span>
                    <StateLine state={r.state} />
                  </span>
                  {r.state.s === "queued" && !running && (
                    <Button variant="ghost" size="sm" icon={<IconX size={16} />} aria-label={t("remove", { name: r.file.name })} onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))} />
                  )}
                </div>
              </PresenceLi>
            ))}
          </Presence>
        </ul>
      )}
      {stopped && <Banner tone="warning">{stopped}</Banner>}
      <AudiencePicker value={audience} onChange={setAudience} disabled={running} />
      <PrivacyNote />
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="primary" onClick={() => void run()} loading={running} disabled={running || queued === 0}>
          {running ? t("running") : t("start", { count: queued })}
        </Button>
        {onCancel && (
          <Button variant="ghost" onClick={onCancel} disabled={running}>
            {cancelLabel ?? t("cancel")}
          </Button>
        )}
      </div>
    </div>
  );
}

function StateLine({ state }: { state: RowState }) {
  const t = useTranslations("history.upload");
  switch (state.s) {
    case "queued":
      return <span className="text-sm text-ink-3">{t("queued")}</span>;
    case "uploading":
    case "reading":
      return (
        <span className="text-sm text-ink-2">
          <Spinner className="align-[-0.125em]" /> {t(state.s)}
        </span>
      );
    case "importing":
      return (
        <span className="text-sm text-ink-2">
          <Spinner className="align-[-0.125em]" /> {t("importing", { done: state.done, total: state.total })}
        </span>
      );
    case "done":
      return (
        <span className={cn("inline-flex items-center gap-1 text-sm", state.meetings ? "text-green" : "text-ink-3")}>
          {state.meetings > 0 && <IconCheck size={14} />}
          {t("done", { meetings: state.meetings, decisions: state.decisions, tasks: state.tasks })}
          {state.failed > 0 && <span className="text-ink-3"> · {t("someFailed", { count: state.failed })}</span>}
        </span>
      );
    case "error":
      return <span className="text-sm text-red">{state.message}</span>;
  }
}
