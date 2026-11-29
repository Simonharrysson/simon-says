import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { buttonVariants } from "@/components/ui/button";
import { IconDownload } from "@/components/ui/icons";
import { PublicShell } from "@/components/views/PublicShell";
import { toLocale } from "@/lib/i18n/config";
import { publicMetadata } from "@/lib/seo";
import { DPA_FILE_NAME, DPA_PATH } from "@/lib/trust";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("trust");
  return publicMetadata({ title: t("metaTitle"), description: t("metaDescription"), path: "/trygghet", locale: toLocale(await getLocale()) });
}

// The trust page for a board or a small company deciding on a pilot (lib/i18n/messages/*/trust.json).
// Every statement is checked against the code, the migrations and the providers' own terms (see the
// PR that added it); update `updated` there, and the biträdesavtal's annex (scripts/dpa/), together.

const toc = ["sparas", "var", "tjanster", "vem", "radera", "lagring", "kryptering", "traning", "avtal", "kontakt"] as const;
const glance = ["audio", "where", "who", "delete"] as const;
const stored = ["audio", "transcript", "notes", "doc", "people", "usage"] as const;
const where = ["db", "server", "docs", "ai"] as const;
const processors = ["elevenlabs", "anthropic", "google", "supabase", "vercel", "resend"] as const;
const processorNames: Record<(typeof processors)[number], string | null> = {
  elevenlabs: "ElevenLabs",
  anthropic: null, // "Anthropic (Claude)", from the catalog
  google: "Google",
  supabase: "Supabase",
  vercel: "Vercel",
  resend: "Resend",
};
const who = ["forening", "private", "tree", "admins", "privat", "ai", "removed", "us"] as const;
const retention = [
  ["audio", "audioTime"],
  ["meetings", "meetingsTime"],
  ["uploads", "uploadsTime"],
  ["driveRead", "driveReadTime"],
  ["guests", "guestsTime"],
  ["aiLog", "aiLogTime"],
  ["usage", "usageTime"],
] as const;
const encryption = ["transit", "rest", "tokens", "rls", "honest"] as const;

const MAIL = "mailto:simon@harrysson.co";
const ANTHROPIC_TERMS = "https://www.anthropic.com/legal/commercial-terms";
const strong = (chunks: ReactNode) => <strong className="font-semibold text-ink">{chunks}</strong>;

// Hairline rows (never a box in a box): the same table look as /integritet.
const tableClass =
  "w-full border-collapse text-sm [&_caption]:sr-only [&_td]:border-b [&_td]:border-line [&_td]:py-3 [&_td]:pr-4 [&_td]:text-left [&_td]:align-top [&_th]:border-b [&_th]:border-line [&_th]:py-3 [&_th]:pr-4 [&_th]:text-left [&_th]:align-top [&_thead_th]:text-xs [&_thead_th]:font-semibold [&_thead_th]:text-ink-3 [&_tbody_th]:font-semibold";

function DpaLink({ label, cta, hint }: { label: string; cta: string; hint: string }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <a href={DPA_PATH} download={DPA_FILE_NAME} type="application/pdf" aria-label={label} className={buttonVariants({ variant: "primary" })}>
        <IconDownload aria-hidden="true" />
        {cta}
      </a>
      <span className="text-sm text-ink-3">{hint}</span>
    </div>
  );
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="flex scroll-mt-24 flex-col gap-4">
      <h2 id={id} className="text-xl">
        {title}
      </h2>
      {children}
    </section>
  );
}

const listClass = "flex list-dash flex-col gap-3 pl-5 text-ink-2 marker:text-ink-3";

export default async function TrustPage() {
  const t = await getTranslations("trust");
  const processorName = (key: (typeof processors)[number]) => processorNames[key] ?? t("processors.anthropic.name");
  const dpa = { label: t("dpa.ctaLabel"), cta: t("dpa.cta"), hint: t("dpa.hint") };
  return (
    <PublicShell signedIn={false}>
      <article className="mx-auto flex w-full max-w-[52rem] flex-col gap-12 px-gutter">
        <header className="flex flex-col gap-4">
          <p className="text-sm text-ink-3">{t("stamp", { date: t("updated") })}</p>
          <h1 className="text-2xl wrap-anywhere">{t("title")}</h1>
          <p className="max-w-[40rem] text-lg text-ink-2">{t("lead")}</p>
          <DpaLink {...dpa} />
        </header>

        {/* Kort sagt: four facts on a tint (no borders), two columns from 40rem. */}
        <section aria-labelledby="kort-sagt" className="rounded-lg bg-sunk p-[clamp(1.25rem,3vw,2rem)]">
          <h2 id="kort-sagt" className="sr-only">
            {t("glance.label")}
          </h2>
          <dl className="grid grid-cols-[minmax(0,1fr)] gap-x-10 gap-y-6 min-[40rem]:grid-cols-2">
            {glance.map((key) => (
              <div key={key} className="flex flex-col gap-1">
                <dt className="font-semibold tracking-[-0.01em]">{t(`glance.${key}Title`)}</dt>
                <dd className="text-ink-2">{t(`glance.${key}Text`)}</dd>
              </div>
            ))}
          </dl>
        </section>

        <nav aria-label={t("tocLabel")} className="flex flex-wrap gap-2 text-sm [&_a]:rounded-md [&_a]:bg-sunk [&_a]:px-[0.7rem] [&_a]:py-[0.3rem] [&_a]:text-ink-2 [&_a]:no-underline [&_a:hover]:text-ink">
          {toc.map((key) => (
            <a key={key} href={`#${key}`}>
              {t(`toc.${key}`)}
            </a>
          ))}
        </nav>

        <div className="flex max-w-[68ch] flex-col gap-12">
          <Section id="sparas" title={t("toc.sparas")}>
            <ul className={listClass}>
              {stored.map((key) => (
                <li key={key}>{t.rich(`stored.${key}`, { strong })}</li>
              ))}
            </ul>
            <p className="text-sm text-ink-3">{t.rich("stored.more", { link: (chunks) => <a href="/integritet">{chunks}</a> })}</p>
          </Section>

          <Section id="var" title={t("toc.var")}>
            <ul className={listClass}>
              {where.map((key) => (
                <li key={key}>{t.rich(`where.${key}`, { strong })}</li>
              ))}
            </ul>
          </Section>
        </div>

        {/* The subprocessor table gets the article's full width: four columns read better wide. */}
        <Section id="tjanster" title={t("toc.tjanster")}>
          {/* Wide: one table. Phones: the same rows stacked (each layout is display:none at the other size). */}
          <table className={`${tableClass} hidden min-[44rem]:table`}>
            <caption>{t("processors.caption")}</caption>
            <thead>
              <tr>
                <th scope="col" className="w-[16%]">
                  {t("processors.service")}
                </th>
                <th scope="col">{t("processors.purpose")}</th>
                <th scope="col">{t("processors.data")}</th>
                <th scope="col" className="w-[22%]">
                  {t("processors.region")}
                </th>
              </tr>
            </thead>
            <tbody>
              {processors.map((key) => (
                <tr key={key}>
                  <th scope="row">{processorName(key)}</th>
                  <td>{t(`processors.${key}.purpose`)}</td>
                  <td className="text-ink-2">{t(`processors.${key}.data`)}</td>
                  <td className="text-ink-2">{t(`processors.${key}.region`)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <ul aria-label={t("processors.caption")} className="flex flex-col min-[44rem]:hidden">
            {processors.map((key) => (
              <li key={key} className="flex flex-col gap-2 border-b border-line py-4 first:pt-0 last:border-b-0 last:pb-0">
                <h3 className="text-base font-semibold">{processorName(key)}</h3>
                <dl className="grid grid-cols-[5rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm [&_dt]:text-ink-3 [&_dd]:text-ink-2">
                  <dt>{t("processors.purpose")}</dt>
                  <dd>{t(`processors.${key}.purpose`)}</dd>
                  <dt>{t("processors.data")}</dt>
                  <dd>{t(`processors.${key}.data`)}</dd>
                  <dt>{t("processors.region")}</dt>
                  <dd>{t(`processors.${key}.region`)}</dd>
                </dl>
              </li>
            ))}
          </ul>
          <p className="max-w-[68ch] text-ink-2">{t.rich("processors.scope", { strong })}</p>
        </Section>

        <div className="flex max-w-[68ch] flex-col gap-12">
          <Section id="vem" title={t("toc.vem")}>
            <ul className={listClass}>
              {who.map((key) => (
                <li key={key}>{t.rich(`who.${key}`, { strong })}</li>
              ))}
            </ul>
          </Section>

          <Section id="radera" title={t("toc.radera")}>
            <ul className={listClass}>
              <li>{t.rich("delete.meeting", { strong })}</li>
              <li>{t("delete.kept")}</li>
              <li>{t.rich("delete.org", { strong })}</li>
              <li>{t.rich("delete.account", { strong })}</li>
              <li>{t.rich("delete.google", { strong, link: (chunks) => <a href="https://myaccount.google.com/connections">{chunks}</a> })}</li>
            </ul>
          </Section>

          <Section id="lagring" title={t("toc.lagring")}>
            <table className={tableClass}>
              <caption>{t("retention.caption")}</caption>
              <thead>
                <tr>
                  <th scope="col" className="w-[38%]">
                    {t("retention.what")}
                  </th>
                  <th scope="col">{t("retention.howLong")}</th>
                </tr>
              </thead>
              <tbody>
                {retention.map(([what, howLong]) => (
                  <tr key={what}>
                    <th scope="row">{t(`retention.${what}`)}</th>
                    <td className="text-ink-2">{t(`retention.${howLong}`)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Section>

          <Section id="kryptering" title={t("toc.kryptering")}>
            <ul className={listClass}>
              {encryption.map((key) => (
                <li key={key}>{t(`encryption.${key}`)}</li>
              ))}
            </ul>
          </Section>

          <Section id="traning" title={t("toc.traning")}>
            <ul className={listClass}>
              <li>{t.rich("training.us", { strong })}</li>
              <li>{t.rich("training.anthropic", { strong, link: (chunks) => <a href={ANTHROPIC_TERMS}>{chunks}</a> })}</li>
              <li>{t.rich("training.elevenlabs", { strong })}</li>
              <li>{t.rich("training.pilot", { strong })}</li>
            </ul>
          </Section>

          <Section id="avtal" title={t("toc.avtal")}>
            <p className="text-ink-2">{t("agreement.roles")}</p>
            <p className="text-ink-2">{t("agreement.what")}</p>
            <DpaLink {...dpa} />
          </Section>

          <Section id="kontakt" title={t("toc.kontakt")}>
            <p className="text-ink-2">{t.rich("contact", { mail: (chunks) => <a href={MAIL}>{chunks}</a> })}</p>
          </Section>
        </div>
      </article>
    </PublicShell>
  );
}
