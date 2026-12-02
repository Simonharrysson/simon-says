import { monogram } from "@/lib/customers/match";
import { cn } from "@/lib/utils";

// A customer's icon (0086): the icon from their own site or an admin's upload, else a calm
// monogram on the sunk tint (grey: colour is status only). Fixed size (no layout shift); no border
// (it sits inside a card).

export function CustomerLogo({ name, src, size = 40, className }: { name: string; src: string | null; size?: 40 | 56; className?: string }) {
  const box = size === 56 ? "size-14 rounded-lg text-lg" : "size-10 rounded-md text-sm";
  if (src)
    return (
      // eslint-disable-next-line @next/next/no-img-element -- a private, same-origin, already-sized PNG
      <img src={src} alt="" width={size} height={size} loading="lazy" decoding="async" className={cn(box, "flex-none bg-sunk object-contain p-1", className)} />
    );
  return (
    <span aria-hidden="true" className={cn(box, "inline-flex flex-none items-center justify-center bg-sunk font-semibold tracking-tight text-ink-2 select-none", className)}>
      {monogram(name)}
    </span>
  );
}
