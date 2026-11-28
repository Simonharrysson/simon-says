"use client";

import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { IconChevronDown, IconDownload } from "@/components/ui/icons";

/**
 * "Ladda ner" on a meeting's page (0072): the meeting as Word or PDF, for any meeting (the only
 * copy when the förening keeps no Google Doc). Each item opens the export route, and the browser
 * downloads ("Möte 2026-11-25 – Hook & Look.docx"); what is in it is what this page shows.
 */
export function DownloadMeeting({ orgId, meetingId }: { orgId: string; meetingId: string }) {
  const t = useTranslations("home.meeting.download");
  // The route answers with an attachment: the page stays, the browser saves the file.
  const go = (url: string) => window.location.assign(url);
  const href = (format: "docx" | "pdf") => `/api/orgs/${orgId}/mote/${meetingId}/ladda-ner?format=${format}`;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="secondary" icon={<IconDownload />} className="max-sm:w-full">
          {t("label")}
          <IconChevronDown size={16} className="ml-1 inline-block align-[-0.2em] text-ink-3" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem hint={t("wordHint")} onSelect={() => go(href("docx"))}>
          {t("word")}
        </DropdownMenuItem>
        <DropdownMenuItem hint={t("pdfHint")} onSelect={() => go(href("pdf"))}>
          {t("pdf")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
