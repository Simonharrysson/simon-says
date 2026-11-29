import { OrgLogo } from "@/components/onboarding/OrgLogo";
import { cn } from "@/lib/utils";

/**
 * An org's small square mark (the switcher's rows and trigger): its logo, or its first letter.
 * Decorative: the name is always written next to it.
 *
 * One wrapper on purpose: the square org icon (branch org-icon) replaces the line below and
 * nothing else changes.
 */
export function OrgMark({ name, src, size = "sm", className }: { name: string; src?: string | null; size?: "xs" | "sm"; className?: string }) {
  return <OrgLogo name={name} src={src} maxAspect={1} size="sm" className={cn(size === "xs" ? "size-6 rounded-[0.3rem] p-0.5 text-xs" : "size-8 rounded-md p-0.5 text-sm", className)} />;
}
