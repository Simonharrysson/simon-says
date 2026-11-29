"use client";

import type { ComponentProps } from "react";
import { Slider as SliderPrimitive } from "radix-ui";
import { cn } from "@/lib/utils";

/**
 * shadcn/ui Slider (Radix), on the tokens: a 4 px track, ink range, a 20 px thumb (a 44 px hit area
 * on touch). Arrow keys, Page Up/Down, Home/End work as Radix gives them; label it with
 * `aria-label` (passed to the thumb).
 */
export function Slider({ className, "aria-label": label, "aria-valuetext": valueText, ...props }: ComponentProps<typeof SliderPrimitive.Root> & { "aria-valuetext"?: string }) {
  return (
    <SliderPrimitive.Root data-slot="slider" className={cn("relative flex h-11 w-full touch-none items-center select-none data-[disabled]:opacity-50", className)} {...props}>
      <SliderPrimitive.Track data-slot="slider-track" className="relative h-1 grow overflow-hidden rounded-full bg-sunk">
        <SliderPrimitive.Range data-slot="slider-range" className="absolute h-full bg-ink" />
      </SliderPrimitive.Track>
      <SliderPrimitive.Thumb
        data-slot="slider-thumb"
        aria-label={label}
        aria-valuetext={valueText}
        className="block size-5 cursor-grab rounded-full bg-ink shadow-[0_1px_3px_rgb(0_0_0/0.3)] transition-transform duration-150 ease-out hover:scale-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus active:scale-95 active:cursor-grabbing motion-reduce:transition-none"
      />
    </SliderPrimitive.Root>
  );
}
