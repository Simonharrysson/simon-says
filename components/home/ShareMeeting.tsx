"use client";

import { useTranslations } from "next-intl";
import { useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { IconCheck, IconCopy, IconLink } from "@/components/ui/icons";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

/**
 * "Dela" on a meeting's page, next to "Ladda ner" (0092): a read-only link to the protocol, and
 * "Sluta dela". Only for someone who may edit the protocol (the page decides; the route checks
 * again). The link shows in the popover as text too, so it can be copied by hand when the
 * clipboard is blocked. A floating surface with no border of its own: the link sits on a tint.
 */
type State = { shared: boolean; url: string | null; canCreate: boolean };

export function ShareMeeting({ meetingId, initial }: { meetingId: string; initial: State }) {
  const t = useTranslations("document.share");
  const id = useId();
  const [state, setState] = useState<State>(initial);
  const { url, shared, canCreate } = state;
  const [busy, setBusy] = useState<"create" | "stop" | null>(null);
  const [note, setNote] = useState<"copied" | "copyFailed" | "stopped" | "error" | null>(null);

  useEffect(() => {
    if (note !== "copied") return;
    const timer = setTimeout(() => setNote(null), 2400);
    return () => clearTimeout(timer);
  }, [note]);

  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setNote("copied");
    } catch {
      (document.getElementById(`${id}-link`) as HTMLInputElement | null)?.select();
      setNote("copyFailed");
    }
  }

  async function call(method: "POST" | "DELETE"): Promise<State | null> {
    const res = await fetch(`/api/meetings/${meetingId}/share-link`, { method }).catch(() => null);
    if (!res?.ok) return null;
    const body = (await res.json().catch(() => null)) as State | null;
    return body && typeof body.shared === "boolean" ? body : null;
  }

  async function create() {
    setBusy("create");
    setNote(null);
    const next = await call("POST");
    setBusy(null);
    if (!next?.url) return setNote("error");
    setState(next);
    await copy(next.url);
  }

  async function stop() {
    setBusy("stop");
    setNote(null);
    const next = await call("DELETE");
    setBusy(null);
    if (!next || next.shared) return setNote("error");
    setState(next);
    setNote("stopped");
  }

  const stopButton = (
    <div>
      <Button variant="danger-quiet" size="sm" loading={busy === "stop"} disabled={busy !== null} onClick={stop}>
        {busy === "stop" ? t("stopping") : t("stop")}
      </Button>
    </div>
  );

  const fade = "animate-in fade-in-0 slide-in-from-bottom-1 duration-200 ease-out motion-reduce:animate-none";
  return (
    <Popover onOpenChange={(open) => !open && setNote((n) => (n === "error" || n === "stopped" ? null : n))}>
      <PopoverTrigger asChild>
        <Button variant="secondary" icon={<IconLink />} className="max-sm:w-full">
          {t("button")}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[min(24rem,calc(100vw-2rem))] p-4" aria-label={t("linkLabel")}>
        <div className="flex flex-col gap-3">
          <p className="text-sm text-ink-2">{t("intro")}</p>
          {url ? (
            <div key="on" className={cn("flex flex-col gap-3", fade)}>
              <label htmlFor={`${id}-link`} className="sr-only">
                {t("linkLabel")}
              </label>
              <div className="flex gap-2">
                <Input
                  id={`${id}-link`}
                  mono
                  readOnly
                  value={url}
                  onFocus={(e) => e.currentTarget.select()}
                  className="flex-1 border-transparent bg-sunk text-ellipsis hover:border-transparent"
                />
                <Button variant="primary" onClick={() => copy(url)} icon={note === "copied" ? <IconCheck /> : <IconCopy />}>
                  <span className="grid">
                    <span className={cn("col-start-1 row-start-1", note === "copied" && "invisible")}>{t("copy")}</span>
                    <span className={cn("col-start-1 row-start-1", note !== "copied" && "invisible")} aria-hidden={note !== "copied"}>
                      {t("copied")}
                    </span>
                  </span>
                </Button>
              </div>
              {stopButton}
            </div>
          ) : shared ? (
            // A working link this page can't show: it is shared all the same.
            <div key="hidden" className={cn("flex flex-col gap-3", fade)}>
              <p className="rounded-md bg-sunk px-3 py-2 text-sm text-ink-2">{t(canCreate ? "hiddenLink" : "restrictedShared")}</p>
              <div className="flex flex-wrap items-center gap-2">
                {canCreate && (
                  <Button variant="secondary" size="sm" icon={<IconLink />} loading={busy === "create"} disabled={busy !== null} onClick={create}>
                    {busy === "create" ? t("creating") : t("newLink")}
                  </Button>
                )}
                {stopButton}
              </div>
            </div>
          ) : canCreate ? (
            <div key="off" className={fade}>
              <Button variant="primary" icon={<IconLink />} loading={busy === "create"} disabled={busy !== null} onClick={create}>
                {busy === "create" ? t("creating") : t("create")}
              </Button>
            </div>
          ) : (
            <p key="none" className={cn("text-sm text-ink-2", fade)}>
              {t("restricted")}
            </p>
          )}
          <p role="status" aria-live="polite" className={cn("text-sm", note === "error" || note === "copyFailed" ? "text-red" : "text-ink-2", !note && "sr-only")}>
            {note ? t(note === "copied" ? "copiedText" : note) : ""}
          </p>
        </div>
      </PopoverContent>
    </Popover>
  );
}
