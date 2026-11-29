"use client";

import type { ComponentProps } from "react";
import { Command as CommandPrimitive } from "cmdk";
import { IconSearch } from "@/components/ui/icons";
import { cn } from "@/lib/utils";

/**
 * shadcn/ui Command (cmdk): a list with a search field. Arrow keys move, Enter chooses, typing
 * filters. No frames inside a floating surface: the field is a tinted strip, rows highlight with a tint.
 */
export function Command({ className, ...props }: ComponentProps<typeof CommandPrimitive>) {
  return <CommandPrimitive data-slot="command" className={cn("flex w-full flex-col text-ink outline-none", className)} {...props} />;
}

export function CommandInput({ className, ...props }: ComponentProps<typeof CommandPrimitive.Input>) {
  // Focus: a deeper tint and an ink icon, not a ring (a ring here is a box in the floating card).
  return (
    <div
      data-slot="command-input-wrapper"
      className="mb-1 flex items-center gap-2 rounded-md bg-sunk px-3 text-ink-3 transition-colors duration-150 has-[:focus-visible]:bg-[color-mix(in_oklab,var(--surface-sunk),var(--ink)_7%)] has-[:focus-visible]:text-ink">
      <IconSearch size={16} aria-hidden="true" />
      <CommandPrimitive.Input
        data-slot="command-input"
        className={cn("min-h-10 w-full min-w-0 bg-transparent text-sm text-ink outline-none placeholder:text-ink-3 max-md:min-h-11", className)}
        {...props}
      />
    </div>
  );
}

export function CommandList({ className, ...props }: ComponentProps<typeof CommandPrimitive.List>) {
  return <CommandPrimitive.List data-slot="command-list" className={cn("max-h-[min(22rem,60dvh)] scroll-py-1 overflow-y-auto overscroll-contain", className)} {...props} />;
}

export function CommandEmpty({ className, ...props }: ComponentProps<typeof CommandPrimitive.Empty>) {
  return <CommandPrimitive.Empty data-slot="command-empty" className={cn("px-3 py-6 text-center text-sm text-ink-3", className)} {...props} />;
}

export function CommandGroup({ className, ...props }: ComponentProps<typeof CommandPrimitive.Group>) {
  return <CommandPrimitive.Group data-slot="command-group" className={cn("[&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:text-ink-3", className)} {...props} />;
}

export function CommandSeparator({ className, ...props }: ComponentProps<typeof CommandPrimitive.Separator>) {
  return <CommandPrimitive.Separator data-slot="command-separator" className={cn("-mx-1 my-1 h-px bg-line", className)} {...props} />;
}

export function CommandItem({ className, ...props }: ComponentProps<typeof CommandPrimitive.Item>) {
  return (
    <CommandPrimitive.Item
      data-slot="command-item"
      className={cn(
        "flex min-h-9 cursor-pointer items-center gap-3 rounded-md px-2 py-1.5 text-sm font-medium outline-none select-none max-md:min-h-11",
        "data-[selected=true]:bg-sunk data-[disabled=true]:cursor-not-allowed data-[disabled=true]:opacity-50",
        className,
      )}
      {...props}
    />
  );
}
