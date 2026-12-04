"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { IconChevronDown } from "@/components/ui/icons";
import { cn } from "@/lib/utils";

/**
 * A quiet section that is closed by default and remembers its state (a cookie, lib/ui/disclosure.ts,
 * read on the server for the first paint). No border of its own: it sits between cards or inside one, so the trigger
 * is a plain row and the content keeps its own cards. `forceOpen` (a link straight to something
 * inside) opens it and brings it into view. Opens and closes at once under reduced motion.
 */
export function RememberedDisclosure({
  cookie,
  initialOpen = false,
  forceOpen = false,
  title,
  hint,
  children,
  className,
  triggerClassName,
  id,
}: {
  cookie: string;
  initialOpen?: boolean;
  forceOpen?: boolean;
  title: ReactNode;
  /** A short line after the title (closed and open). */
  hint?: ReactNode;
  children: ReactNode;
  className?: string;
  triggerClassName?: string;
  id?: string;
}) {
  const [open, setOpen] = useState(initialOpen || forceOpen);
  const root = useRef<HTMLDivElement>(null);
  const [seenForce, setSeenForce] = useState(forceOpen);
  if (seenForce !== forceOpen) {
    setSeenForce(forceOpen);
    if (forceOpen) setOpen(true);
  }
  useEffect(() => {
    if (!forceOpen) return;
    // Opened by a link: remembered as open, so a refresh or a form's redirect keeps it.
    document.cookie = `${cookie}=1; path=/; max-age=31536000; samesite=lax`;
    root.current?.scrollIntoView({ block: "start", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }, [forceOpen, cookie]);

  const change = (next: boolean) => {
    setOpen(next);
    document.cookie = `${cookie}=${next ? "1" : "0"}; path=/; max-age=31536000; samesite=lax`;
  };

  return (
    <Collapsible ref={root} open={open} onOpenChange={change} className={cn("flex flex-col scroll-mt-24", className)} id={id}>
      <CollapsibleTrigger
        className={cn(
          "group flex min-h-11 w-full flex-wrap items-center gap-x-2 rounded-md text-left text-sm font-medium text-ink-2 transition-colors duration-150 ease-out hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink active:scale-[0.99] motion-reduce:transition-none",
          triggerClassName,
        )}
      >
        <IconChevronDown size={16} className="flex-none text-ink-3 transition-transform duration-200 ease-out group-data-[state=closed]:-rotate-90 motion-reduce:transition-none" />
        <span>{title}</span>
        {hint && <span className="font-normal text-ink-3">{hint}</span>}
      </CollapsibleTrigger>
      <CollapsibleContent className="motion-safe:data-[state=open]:animate-panel-in">
        <div className="pt-3">{children}</div>
      </CollapsibleContent>
    </Collapsible>
  );
}
