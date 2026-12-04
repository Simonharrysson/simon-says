"use client";

import { useTranslations } from "next-intl";

import { useEffect, useId, useRef, useState } from "react";
import { Presence, PresenceLi } from "@/components/motion/Presence";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { IconCheck, IconMic, IconPencil } from "@/components/ui/icons";
import { speakerKeyString, type AssignResult, type PersonOption, type Speaker, type SpeakerChoice, type SpeakerKey } from "./types";

/** Shown at first: the voices that talked most. The rest wait behind "Visa alla". */
const TOP = 3;
/** A voice with less talk than this (a cough, a "ja") is hidden until "Visa alla". */
const MIN_TALK_SECONDS = 4;

/**
 * Who is talking, and a calm way to say who they are. An unnamed voice shows what it actually
 * said (one or two short quotes) so the room can tell who it is, with a name field right there
 * (the förening's people offered as you type; any name in Privat). Unsure names show "Anna?" with
 * Stämmer. Only the voices that talked most show at first; the rest, and voices with only a few
 * words, are behind "Visa alla (N)". Naming a voice renames its lines in the transcript at once.
 */
export function SpeakerList({
  speakers,
  people,
  quotes,
  onAssign,
  onSeparate,
  onVoiceOff,
  bare,
  divided,
  focusRequest,
}: {
  speakers: Speaker[];
  /** Names to offer: the org's person list (meeting attendees first is a good order). */
  people: PersonOption[];
  /** What each voice said lately, by `speakerKeyString` (lib/live/turns speakerQuotes). */
  quotes?: Map<string, string[]>;
  onAssign: (speaker: SpeakerKey, choice: SpeakerChoice) => void | Promise<AssignResult>;
  /** "Inte samma person": take one label back out of a merged entry. */
  onSeparate?: (part: SpeakerKey) => void;
  /** "Stämmer inte" on "även Simon (röst)" (off) and "Ångra" (back on) for this entry in this meeting. */
  onVoiceOff?: (speaker: SpeakerKey, off: boolean) => void;
  /** Inside the live surface: no frame of its own. */
  bare?: boolean;
  /** Below another section in the surface: a hairline above. */
  divided?: boolean;
  /** "Name this voice" from the transcript: show it (expand if needed) and focus its name field. */
  focusRequest?: { key: string; n: number } | null;
}) {
  const t = useTranslations("live.speakers");
  const [editing, setEditing] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  /** Voices named here this session stay in view (they would drop below the ones still to name). */
  const [namedHere, setNamedHere] = useState<Set<string>>(() => new Set());
  /**
   * Voices whose name field is in use (typed in, focused or saving): the row and its field stay,
   * through a re-ranking poll and the optimistic name, so an error can be shown where it was typed.
   */
  const [drafts, setDrafts] = useState<Set<string>>(() => new Set());
  const setDraft = (key: string, on: boolean) =>
    setDrafts((s) => {
      if (s.has(key) === on) return s;
      const next = new Set(s);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  const assign = (speaker: SpeakerKey, choice: SpeakerChoice) => {
    const key = speakerKeyString(speaker);
    setNamedHere((s) => (s.has(key) ? s : new Set(s).add(key)));
    return onAssign(speaker, choice);
  };
  const unknown = speakers.filter((s) => !s.displayName || s.needsConfirm).length;

  // The voices shown at first: up to three that talked more than a word, in the order heard.
  // Voices still to name (or confirm) come first: they are what the list is for.
  const todo = (s: Speaker) => Number(!s.displayName || s.needsConfirm);
  const byRank = (a: Speaker, b: Speaker) => todo(b) - todo(a) || (b.talkSeconds ?? 0) - (a.talkSeconds ?? 0);
  const talked = speakers.filter((s) => (s.talkSeconds ?? MIN_TALK_SECONDS) >= MIN_TALK_SECONDS);
  // Early on nobody has talked 4 s yet: then the ones that talked most anyway, never an empty list.
  const ranked = [...(talked.length ? talked : speakers)].sort(byRank).slice(0, TOP);
  const top = new Set(ranked.map(speakerKeyString));
  const requested = focusRequest?.key ?? null;
  const shown = all
    ? speakers
    : speakers.filter((s) => {
        const key = speakerKeyString(s);
        return top.has(key) || key === requested || key === editing || namedHere.has(key) || drafts.has(key);
      });
  const hidden = speakers.length - shown.length;

  useEffect(() => {
    if (!focusRequest) return;
    const speaker = speakers.find((s) => speakerKeyString(s) === focusRequest.key);
    // A named or unsure voice: open its field (an unnamed one always has it).
    if (speaker?.displayName) setEditing(focusRequest.key);
    // After the row is there (and its field), focus it.
    requestAnimationFrame(() => document.getElementById(fieldId(focusRequest.key))?.focus());
    // Only a new request (n) moves focus, not a refreshed list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusRequest?.n]);

  return (
    <section className={cn("flex flex-col", !bare && "overflow-hidden rounded-lg bg-surface shadow-panel", divided && "border-t border-line")} aria-labelledby="speakers-title">
      <div className="flex items-center justify-between gap-3 px-6 pt-4 pb-3">
        <h2 id="speakers-title" className="text-base font-semibold tracking-[-0.01em]">
          {t("title")}
        </h2>
        {unknown > 0 && <Badge tone="info">{t("toConfirm", { count: unknown })}</Badge>}
      </div>
      {speakers.length === 0 ? (
        <p className="px-6 pb-5 text-sm text-ink-3">{t("empty")}</p>
      ) : (
        <>
          <ul aria-label={t("listLabel")}>
            {/* A voice heard for the first time (or shown by "Visa alla") opens in. */}
            <Presence>
              {shown.map((speaker) => {
                const key = speakerKeyString(speaker);
                return (
                  <PresenceLi key={key}>
                    <SpeakerRow
                      speaker={speaker}
                      people={people}
                      quotes={quotes?.get(key) ?? []}
                      editing={editing === key}
                      onEdit={(on) => setEditing(on ? key : null)}
                      onAssign={assign}
                      onSeparate={onSeparate}
                      onVoiceOff={onVoiceOff}
                      draft={drafts.has(key)}
                      onDraft={(on) => setDraft(key, on)}
                    />
                  </PresenceLi>
                );
              })}
            </Presence>
          </ul>
          {(hidden > 0 || (all && speakers.length > TOP)) && (
            <button
              type="button"
              className="mx-4 mb-3 inline-flex min-h-11 cursor-pointer items-center self-start rounded-md px-2 text-sm font-semibold text-ink-2 transition-[color,background-color,scale] duration-120 hover:bg-sunk hover:text-ink active:scale-[0.98] motion-reduce:active:scale-100"
              aria-expanded={all}
              onClick={() => setAll((v) => !v)}
            >
              {all ? t("showFewer") : t("showAll", { count: speakers.length })}
            </button>
          )}
        </>
      )}
    </section>
  );
}

const fieldId = (key: string) => `speaker-name-${key.replace(/[^a-zA-Z0-9_-]/g, "-")}`;

function SpeakerRow({
  speaker,
  people,
  quotes,
  editing,
  onEdit,
  onAssign,
  onSeparate,
  onVoiceOff,
  draft,
  onDraft,
}: {
  speaker: Speaker;
  people: PersonOption[];
  quotes: string[];
  editing: boolean;
  onEdit: (on: boolean) => void;
  onAssign: (speaker: SpeakerKey, choice: SpeakerChoice) => void | Promise<AssignResult>;
  onSeparate?: (part: SpeakerKey) => void;
  onVoiceOff?: (speaker: SpeakerKey, off: boolean) => void;
  /** Its name field is in use: keep it, even once the (optimistic) name is set. */
  draft: boolean;
  onDraft: (on: boolean) => void;
}) {
  const t = useTranslations("live.speakers");
  const named = Boolean(speaker.displayName) && !speaker.needsConfirm;
  const unsure = Boolean(speaker.displayName) && speaker.needsConfirm;
  // Unnamed: the field is there from the start (one step, no Välj first). Named: on the pencil.
  const asking = !speaker.displayName || editing || draft;

  return (
    <div className="flex flex-col gap-2 border-t border-line px-6 py-3">
      <div className="flex min-h-9 items-center gap-2">
        <span className="flex min-w-0 flex-auto items-baseline gap-2">
          <span className={cn("truncate font-semibold", !named && "text-blue")}>
            {speaker.displayName ? (
              <>
                {speaker.displayName}
                {unsure && "?"}
              </>
            ) : (
              speaker.label
            )}
          </span>
          {named && <span className="font-mono text-xs whitespace-nowrap text-ink-3">{speaker.label}</span>}
          {speaker.byVoice && named && (
            // Röster: named by a recognised voice (Konto → Din röst), not by a person.
            <span className="flex flex-none items-center gap-1 text-xs whitespace-nowrap text-ink-3">
              <IconMic size={12} aria-hidden="true" />
              {t("byVoice")}
            </span>
          )}
          {speaker.byChannel && named && !speaker.byVoice && (
            // A video call: named by the side of the call it is heard on, not by a person.
            <span className="flex-none text-xs whitespace-nowrap text-ink-3">{t(speaker.byChannel === "mic" ? "byMic" : "byCall")}</span>
          )}
        </span>
        <span className="flex flex-none gap-1">
          {unsure && !editing && (
            <Button
              size="sm"
              icon={<IconCheck size={16} />}
              onClick={() =>
                void onAssign(speaker, {
                  personId: people.find((p) => p.name === speaker.displayName)?.id ?? null,
                  displayName: speaker.displayName!,
                })
              }
            >
              {t("correct")}
            </Button>
          )}
          {speaker.displayName && (
            <Button size="sm" variant="ghost" iconOnly icon={<IconPencil size={16} />} onClick={() => onEdit(!editing)} aria-expanded={editing}>
              {t("rename", { label: speaker.label })}
            </Button>
          )}
        </span>
      </div>
      {speaker.alsoVoices?.length ? (
        // Röster: some of this label's lines carry another recognised voice; one tap if that's wrong.
        <p className="flex flex-wrap items-center gap-x-2 text-sm text-ink-3">
          <IconMic size={12} aria-hidden="true" />
          {speaker.alsoVoices.map((name) => t("alsoVoice", { name })).join(", ")}
          {onVoiceOff && (
            <button
              type="button"
              onClick={() => onVoiceOff({ elSessionId: speaker.elSessionId, speakerLabel: speaker.speakerLabel }, true)}
              aria-label={t("voiceWrongLabel", { name: speaker.alsoVoices.join(", ") })}
              className="-my-2 inline-flex min-h-11 cursor-pointer items-center rounded-md px-1.5 font-semibold text-ink-2 underline-offset-2 transition-colors duration-120 hover:bg-sunk hover:text-ink active:scale-[0.98] motion-reduce:active:scale-100"
            >
              {t("voiceWrong")}
            </button>
          )}
        </p>
      ) : null}
      {speaker.voiceOff && onVoiceOff ? (
        // Gentle and reversible: the voice is off here until someone takes it back.
        <p className="flex flex-wrap items-center gap-x-1 text-sm text-ink-3">
          <IconMic size={12} aria-hidden="true" />
          {t("voiceOff")} ·
          <button
            type="button"
            onClick={() => onVoiceOff({ elSessionId: speaker.elSessionId, speakerLabel: speaker.speakerLabel }, false)}
            aria-label={t("voiceUndoLabel")}
            className="-my-2 inline-flex min-h-11 cursor-pointer items-center rounded-md px-1.5 font-semibold text-ink-2 underline-offset-2 transition-colors duration-120 hover:bg-sunk hover:text-ink active:scale-[0.98] motion-reduce:active:scale-100"
          >
            {t("voiceUndo")}
          </button>
        </p>
      ) : null}
      {!named && quotes.length > 0 && (
        // What this voice said: the way to tell who it is.
        <ul className="flex flex-col gap-1 text-sm text-ink-2" aria-label={t("saidLabel", { label: speaker.label })}>
          {quotes.map((q) => (
            <li key={q} className="wrap-anywhere">
              ”{q}”
            </li>
          ))}
        </ul>
      )}
      {editing && onSeparate && speaker.parts?.length ? (
        // A wrong merge (two people, one name): take a label back out, to be named on its own.
        <p className="flex flex-wrap items-center gap-x-1 text-sm text-ink-3">
          {t("notSame")}
          {speaker.parts.map((part) => (
            <button
              key={`${part.elSessionId}::${part.speakerLabel}`}
              type="button"
              onClick={() => {
                onSeparate({ elSessionId: part.elSessionId, speakerLabel: part.speakerLabel });
                onEdit(false);
              }}
              aria-label={t("separate", { label: part.label })}
              className="-my-2 inline-flex min-h-11 cursor-pointer items-center rounded-md px-1.5 font-semibold text-ink-2 underline-offset-2 transition-colors duration-120 hover:bg-sunk hover:text-ink active:scale-[0.98] motion-reduce:active:scale-100"
            >
              {part.label}
            </button>
          ))}
        </p>
      ) : null}
      {asking && (
        <NameField
          speaker={speaker}
          people={people}
          initial={editing ? (speaker.displayName ?? "") : ""}
          onDone={() => {
            onDraft(false);
            onEdit(false);
          }}
          onDraft={onDraft}
          onAssign={onAssign}
          cancellable={editing}
        />
      )}
    </div>
  );
}

/** "Vem är detta?" as a field: type a name (the förening's people are offered) and Enter. */
function NameField({
  speaker,
  people,
  initial,
  onAssign,
  onDone,
  onDraft,
  cancellable,
}: {
  speaker: Speaker;
  people: PersonOption[];
  initial: string;
  onAssign: (speaker: SpeakerKey, choice: SpeakerChoice) => void | Promise<AssignResult>;
  onDone: () => void;
  /** The field is in use (text typed, or saving). */
  onDraft: (on: boolean) => void;
  cancellable: boolean;
}) {
  const t = useTranslations("live.speakers");
  const listId = useId();
  const [name, setName] = useState(initial);
  const [error, setError] = useState<AssignResult | null>(null);
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const id = fieldId(speakerKeyString(speaker));
  const clean = name.trim();

  const submit = async () => {
    if (!clean || saving) return;
    const person = people.find((p) => p.name.toLocaleLowerCase("sv") === clean.toLocaleLowerCase("sv"));
    setSaving(true);
    setError(null);
    const result = await Promise.resolve(onAssign(speaker, person ? { personId: person.id, displayName: person.name } : { personId: null, displayName: clean }));
    setSaving(false);
    if (result && result !== "ok") {
      setError(result);
      input.current?.focus();
      return;
    }
    onDone();
  };

  return (
    <form
      className="flex flex-col gap-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="flex items-center gap-2">
        <label className="sr-only" htmlFor={id}>
          {t("nameFor", { label: speaker.label })}
        </label>
        <Input
          ref={input}
          id={id}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setError(null);
            onDraft(Boolean(e.target.value.trim()) || saving);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape" && cancellable) onDone();
          }}
          placeholder={t("who")}
          maxLength={100}
          autoComplete="off"
          list={people.length ? listId : undefined}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
        />
        {people.length > 0 && (
          <datalist id={listId}>
            {people.map((p) => (
              <option key={p.id} value={p.name} />
            ))}
          </datalist>
        )}
        <Button type="submit" variant={clean ? "primary" : "secondary"} disabled={!clean} loading={saving}>
          {t("save")}
        </Button>
      </div>
      {error && (
        <p id={`${id}-error`} role="alert" className="text-sm text-red">
          {error === "bad_name" ? t("badName") : t("failed")}
        </p>
      )}
    </form>
  );
}
