import { useTranslations } from "next-intl";
import { DownloadButton } from "@/components/landing/DownloadButton";
import { HeroDemo } from "@/components/landing/HeroDemo";
import { Enter } from "@/components/motion/Enter";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { buttonVariants } from "@/components/ui/button";
import { IconArrowRight } from "@/components/ui/icons";
import { cn } from "@/lib/utils";

export interface LandingViewProps {
  /** Signed-in user, if any. */
  user: { email: string; id: string } | null;
}

/** The FAQ's questions, in order (the FAQPage JSON-LD in app/page.tsx uses the same list). */
export const FAQ_KEYS = [1, 2, 3, 4, 5, 6] as const;

const STEPS = [1, 2, 3] as const;
const FACTS = ["audio", "pause", "delete"] as const;

const wrap = "mx-auto w-full max-w-page px-gutter";
const sectionY = "py-[clamp(4.5rem,10vw,8rem)]";
/** Headings in Instrument Serif 400 (the wordmark's face; never faux-bolded). */
const serif = "font-logo font-normal [font-synthesis:none]";
const h2Class = cn(serif, "text-[clamp(2.25rem,1.6rem+2.6vw,3.75rem)] leading-[1.04] tracking-[-0.01em] text-balance");

/**
 * The public front page for the Mac app: what it does and the download, how it works in three
 * steps, privacy in three facts, questions, and one last download. Calm on purpose: one idea per
 * line, details behind /trygghet and /integritet. Every claim is true of the product today; the
 * demo uses fictional names (docs/ui.md, PRODUCT.md).
 */
export function LandingView({ user }: LandingViewProps) {
  const t = useTranslations("landing");
  return (
    <>
      {/* ---------- Hero ---------- */}
      <section className="pt-[clamp(3rem,7vw,6rem)] pb-[clamp(3rem,6vw,5rem)]" aria-labelledby="hero-title">
        {/* Rises in on a client navigation only; the first load paints the final frame (LCP). */}
        <Enter>
          <div className={cn(wrap, "flex flex-col items-center gap-5 text-center")}>
            <h1 id="hero-title" data-enter-item className={cn(serif, "max-w-[14ch] text-[clamp(2.75rem,1.6rem+5vw,6rem)] leading-[0.98] tracking-[-0.015em] text-balance")}>
              {t("heroTitle")}
            </h1>
            <p data-enter-item className="max-w-[34rem] text-lg text-ink-2 min-[48rem]:text-xl min-[48rem]:leading-[1.5]">
              {t("heroText")}
            </p>
            <div data-enter-item className="flex w-full flex-col items-center gap-3 pt-2">
              <div className="flex flex-wrap items-center justify-center gap-2 max-[30rem]:w-full max-[30rem]:flex-col max-[30rem]:items-stretch">
                <DownloadButton className="max-[30rem]:w-full" />
                <a
                  href={user ? "/hem" : "/login?next=/hem"}
                  className={cn(buttonVariants({ variant: "ghost", size: "lg" }), "max-[30rem]:w-full")}
                >
                  <span>{user ? t("toApp") : t("web")}</span>
                  {user && <IconArrowRight size={18} aria-hidden="true" />}
                </a>
              </div>
              <p className="text-sm text-ink-3">{t("downloadNote")}</p>
              {user && <p className="text-sm text-ink-3">{t("signedInAs", { email: user.email })}</p>}
            </div>
          </div>
        </Enter>
        <div className={cn(wrap, "mt-[clamp(2.5rem,5vw,4rem)]")}>
          <HeroDemo />
        </div>
      </section>

      {/* ---------- Så funkar det ---------- */}
      <section id="sa-funkar-det" className={cn("scroll-mt-16", sectionY)} aria-labelledby="sa-funkar-det-title">
        <div className={wrap}>
          <h2 id="sa-funkar-det-title" className={cn(h2Class, "mb-[clamp(2.5rem,5vw,4rem)]")}>
            {t("how.title")}
          </h2>
          <ol className="grid grid-cols-[minmax(0,1fr)] gap-x-[clamp(1.5rem,3vw,2.5rem)] gap-y-10 min-[56rem]:grid-cols-3">
            {STEPS.map((n) => (
              <li key={n} className="flex flex-col gap-2 border-t border-ink pt-4">
                <span aria-hidden="true" className="font-mono text-sm text-ink-3 tabular-nums">
                  0{n}
                </span>
                <h3 className="text-lg font-semibold tracking-[-0.015em]">{t(`how.s${n}Title`)}</h3>
                <p className="max-w-[30rem] text-ink-2">{t(`how.s${n}Text`)}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* ---------- Trygghet ---------- */}
      <section id="trygghet" className={cn("scroll-mt-16 bg-sunk", sectionY)} aria-labelledby="trygghet-title">
        <div className={wrap}>
          <h2 id="trygghet-title" className={cn(h2Class, "mb-[clamp(2.5rem,5vw,4rem)]")}>
            {t("privacy.title")}
          </h2>
          <dl className="grid grid-cols-[minmax(0,1fr)] gap-x-[clamp(1.5rem,3vw,2.5rem)] gap-y-8 min-[56rem]:grid-cols-3">
            {FACTS.map((key) => (
              <div key={key} className="flex flex-col gap-1 border-t border-line pt-4">
                <dt className="font-semibold tracking-[-0.01em]">{t(`privacy.${key}Title`)}</dt>
                <dd className="text-ink-2">{t(`privacy.${key}Text`)}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-10 text-ink-2">{t.rich("privacy.more", { link: (chunks) => <a href="/trygghet">{chunks}</a> })}</p>
        </div>
      </section>

      {/* ---------- FAQ ---------- */}
      <section id="faq" className={cn("scroll-mt-16", sectionY)} aria-labelledby="faq-title">
        <div className={cn(wrap, "grid grid-cols-[minmax(0,1fr)] gap-x-[clamp(2rem,6vw,6rem)] gap-y-8 min-[60rem]:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]")}>
          <h2 id="faq-title" className={cn(h2Class, "min-[60rem]:sticky min-[60rem]:top-28 min-[60rem]:self-start")}>
            {t("faq.title")}
          </h2>
          <Accordion type="single" collapsible className="border-t border-line">
            {FAQ_KEYS.map((n) => (
              <AccordionItem key={n} value={`q${n}`}>
                <AccordionTrigger>{t(`faq.q${n}`)}</AccordionTrigger>
                <AccordionContent>{t.rich(`faq.a${n}`, { link: (chunks) => <a href="/integritet">{chunks}</a> })}</AccordionContent>
              </AccordionItem>
            ))}
          </Accordion>
        </div>
      </section>

      {/* ---------- Sista uppmaningen ---------- */}
      <section className="pb-[clamp(3rem,8vw,6rem)]" aria-labelledby="close-title">
        <div className={wrap}>
          <div className="flex flex-col items-center gap-5 rounded-3xl bg-ink px-[clamp(1.5rem,6vw,5rem)] py-[clamp(3rem,8vw,6rem)] text-center text-on-ink">
            <h2 id="close-title" className={cn(serif, "max-w-[16ch] text-[clamp(2.25rem,1.4rem+3.6vw,4.5rem)] leading-[1.02] tracking-[-0.01em] text-balance")}>
              {t("close.title")}
            </h2>
            <p className="max-w-[34rem] text-lg text-on-ink/80">{user ? t("close.signedIn") : t("close.text")}</p>
            {/* The focus ring in the panel's own text colour: the site's blue is too faint on ink in dark mode. */}
            <div className="mt-3 flex flex-col items-center gap-3 max-[30rem]:w-full [&_a:focus-visible]:outline-on-ink">
              <div className="flex flex-wrap items-center justify-center gap-2 max-[30rem]:w-full max-[30rem]:flex-col max-[30rem]:items-stretch">
                <DownloadButton variant="secondary" className="max-[30rem]:w-full" />
                {user && (
                  <a
                    href="/hem"
                    className={cn(buttonVariants({ size: "lg" }), "border-transparent bg-transparent text-on-ink hover:bg-on-ink/10 max-[30rem]:w-full")}
                  >
                    <span>{t("toApp")}</span>
                    <IconArrowRight size={18} aria-hidden="true" />
                  </a>
                )}
              </div>
              <p className="text-sm text-on-ink/70">{t("downloadNote")}</p>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
