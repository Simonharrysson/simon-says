"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { IconMic } from "@/components/ui/icons";
import { StartPreview, type PreviewTemplate } from "./StartPreview";

export interface StartDisclosureProps {
  /** The card's other actions (Se beslut och uppgifter, Förbered nästa möte), before the toggle. */
  actions: ReactNode;
  templates: PreviewTemplate[];
  initialKey: string;
  startHref: string;
  /** The toggle's look: a quiet ghost beside a primary action, else secondary. */
  variant?: "secondary" | "ghost";
}

/**
 * The just ended card's "Starta möte": the recent meeting stays the card, and the button opens the
 * page "Starta mötet" will create (and its template picker) under a divider, inside the same card,
 * so every start goes through the same preview. Opened on a press only (no layout shift on load);
 * the page has a fixed height, so it opens to one known size; it rises in, or appears at once
 * under reduced motion. Focus moves to the new part; the toggle goes (one way to start at a time).
 */
export function StartDisclosure({ actions, templates, initialKey, startHref, variant = "ghost" }: StartDisclosureProps) {
  const t = useTranslations("start.hero");
  const [open, setOpen] = useState(false);
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) panel.current?.focus({ preventScroll: true });
  }, [open]);

  return (
    <>
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
        {actions}
        {!open && (
          <Button variant={variant} size="lg" icon={<IconMic />} aria-expanded={false} aria-controls={id} onClick={() => setOpen(true)} className="max-sm:w-full">
            {t("start")}
          </Button>
        )}
      </div>
      {open && (
        <div
          id={id}
          ref={panel}
          tabIndex={-1}
          role="region"
          aria-label={t("startPanel")}
          data-start-panel
          className="animate-panel-in border-t border-line pt-4 outline-none"
        >
          <StartPreview templates={templates} initialKey={initialKey} startHref={startHref} />
        </div>
      )}
    </>
  );
}
