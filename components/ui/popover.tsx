"use client";

import type { ComponentProps } from "react";
import { Popover as PopoverPrimitive } from "radix-ui";
import { cn } from "@/lib/utils";

/**
 * shadcn/ui Popover (Radix): a floating surface (`shadow-lift`, no border) that Esc closes, focus
 * returning to the trigger. Same look and entrance as DropdownMenuContent.
 */
export const Popover = PopoverPrimitive.Root;
export const PopoverTrigger = PopoverPrimitive.Trigger;
export const PopoverAnchor = PopoverPrimitive.Anchor;

export function PopoverContent({ className, sideOffset = 6, align = "end", ...props }: ComponentProps<typeof PopoverPrimitive.Content>) {
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content
        data-slot="popover-content"
        sideOffset={sideOffset}
        align={align}
        collisionPadding={16}
        className={cn(
          "z-50 w-[min(20rem,calc(100vw-2rem))] rounded-lg bg-surface p-1 text-ink shadow-lift outline-none",
          "origin-(--radix-popover-content-transform-origin) duration-150 ease-out data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-97",
          className,
        )}
        {...props}
      />
    </PopoverPrimitive.Portal>
  );
}
