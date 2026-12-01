"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import type { FormAction } from "@/components/ui/ConfirmAction";
import { Field, hintClass } from "@/components/ui/Field";
import { SubmitButton } from "@/components/ui/SubmitButton";

// Admins on a customer's page (0085): its name, its website (the icon is fetched from it, never
// from a logo service) and "Byt logga". One quiet section, rows divided by hairlines (no boxes).

export function CustomerSettings({
  orgId,
  customerId,
  name,
  website,
  rename,
  subject = null,
}: {
  orgId: string;
  customerId: string;
  name: string;
  website: string | null;
  rename: FormAction;
  /** The brief subject linked to this customer: "Inte denna kund" unlinks it for good. */
  subject?: string | null;
}) {
  const t = useTranslations("foretag.customers");
  const router = useRouter();
  const [site, setSite] = useState(website ?? "");
  const [busy, setBusy] = useState<"site" | "logo" | "unlink" | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const file = useRef<HTMLInputElement>(null);

  const saveSite = async () => {
    setBusy("site");
    setMsg(null);
    try {
      const res = await fetch(`/api/orgs/${orgId}/customers/${customerId}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ website: site }) });
      const json = (await res.json().catch(() => null)) as { website?: string | null; message?: string } | null;
      if (!res.ok) return setMsg({ ok: false, text: json?.message ?? t("doneFailed") });
      setSite(json?.website ?? "");
      setMsg({ ok: true, text: t("websiteSaved") });
      router.refresh();
    } finally {
      setBusy(null);
    }
  };

  const upload = async (f: File) => {
    setBusy("logo");
    setMsg(null);
    try {
      const body = new FormData();
      body.set("logo", f);
      const res = await fetch(`/api/orgs/${orgId}/customers/${customerId}/logo`, { method: "POST", body });
      const json = (await res.json().catch(() => null)) as { message?: string } | null;
      if (!res.ok) return setMsg({ ok: false, text: json?.message ?? t("doneFailed") });
      setMsg({ ok: true, text: t("logoSaved") });
      router.refresh();
    } finally {
      setBusy(null);
      if (file.current) file.current.value = "";
    }
  };

  const unlink = async () => {
    if (!subject) return;
    setBusy("unlink");
    setMsg(null);
    try {
      const res = await fetch(`/api/orgs/${orgId}/customers/${customerId}/unlink`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ subject }) });
      const json = (await res.json().catch(() => null)) as { message?: string } | null;
      if (!res.ok) return setMsg({ ok: false, text: json?.message ?? t("doneFailed") });
      router.push(`/orgs/${orgId}?flik=kunder`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex flex-col divide-y divide-line">
      <form action={rename} className="flex flex-wrap items-end gap-3 pb-5">
        <input type="hidden" name="orgId" value={orgId} />
        <input type="hidden" name="customerId" value={customerId} />
        <Field id="customer-name" name="name" label={t("renameLabel")} defaultValue={name} required maxLength={80} className="min-w-[14rem] flex-1" />
        <SubmitButton variant="secondary" pendingLabel={t("saving")}>
          {t("save")}
        </SubmitButton>
      </form>
      <form
        className="flex flex-wrap items-end gap-3 py-5"
        onSubmit={(e) => {
          e.preventDefault();
          void saveSite();
        }}
      >
        <Field
          id="customer-website"
          name="website"
          label={t("websiteLabel")}
          placeholder={t("websitePlaceholder")}
          value={site}
          onChange={(e) => setSite(e.target.value)}
          maxLength={300}
          inputMode="url"
          autoComplete="off"
          className="min-w-[14rem] flex-1"
        />
        <Button type="submit" variant="secondary" disabled={busy !== null}>
          {busy === "site" ? t("saving") : t("save")}
        </Button>
        <p className={`${hintClass} basis-full`}>{t("websiteHint")}</p>
      </form>
      <div className="flex flex-wrap items-center gap-3 pt-5">
        <input ref={file} id="customer-logo" type="file" aria-label={t("changeLogo")} tabIndex={-1} accept="image/png,image/jpeg,image/webp" className="sr-only" onChange={(e) => e.target.files?.[0] && void upload(e.target.files[0])} />
        <Button variant="secondary" disabled={busy !== null} onClick={() => file.current?.click()}>
          {busy === "logo" ? t("saving") : t("changeLogo")}
        </Button>
        <p role="status" aria-live="polite" className={msg && !msg.ok ? "text-sm font-medium text-red" : hintClass}>
          {msg?.text}
        </p>
      </div>
      {subject && (
        <div className="mt-5 flex flex-wrap items-center gap-3 pt-5">
          <Button variant="secondary" disabled={busy !== null} onClick={() => void unlink()}>
            {busy === "unlink" ? t("saving") : t("notThisCustomer")}
          </Button>
          <p className={hintClass}>{t("notThisHint", { subject })}</p>
        </div>
      )}
    </div>
  );
}
