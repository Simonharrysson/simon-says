"use client";

import { useTranslations } from "next-intl";
import { type ReactNode } from "react";
import { DocPlaceTiles } from "@/components/onboarding/DocPlaceTiles";
import type { DocMode } from "@/lib/orgs/doc-mode";
import { SaveState } from "./SaveState";
import { useDocPlace } from "./useDocPlace";
import { FolderStep, VoicesStep, type DriveAccountResult } from "@/components/onboarding/steps";
import { connectDriveAccount, disconnectDriveAccount } from "@/app/(app)/orgs/drive-account-actions";
import type { DriveAccountView } from "@/lib/google/drive-account-rules";
import { useMeetingFolderPicker } from "@/components/views/useMeetingFolderPicker";

// Möten's own editors, rendered by Inställningar → Möten and by Kom igång's steps 3 and 6 alike.

/**
 * Where the förening's meeting documents live: the three tiles (Google Drive · OneDrive · Ladda upp),
 * and under Google Drive the meeting folder (admins pick it in the Google Picker; saved at once) and
 * the förening's own Drive account it lives in (0070: "Använd ett annat Google-konto").
 * `uploadEnabled` / `uploadPanel`: the hook for the upload PR (off: the tile says "Kommer snart").
 */
export function MeetingFolderSetting({
  orgId,
  folderName,
  folderSet,
  pickerEnabled,
  driveAccount = null,
  driveResult = null,
  from = "installningar",
  stuckShares = 0,
  uploadEnabled = true,
  uploadPanel,
  team = false,
  docMode = "drive",
  docPlace,
  orgName,
  stuckOwners = [],
}: {
  orgId: string;
  folderName: string | null;
  folderSet: boolean;
  pickerEnabled: boolean;
  driveAccount?: DriveAccountView | null;
  driveResult?: DriveAccountResult | null;
  from?: "kom-igang" | "installningar";
  /** 0070: shares of deleted accounts still waiting for the förening's account. */
  stuckShares?: number;
  /** The Ladda upp tile works (the upload PR); `uploadPanel` is what it shows when chosen. */
  uploadEnabled?: boolean;
  uploadPanel?: ReactNode;
  /** "Teamet" wording instead of "styrelsen" (Kom igång's preset, 0073). */
  team?: boolean;
  /** The org's saved mode (0074): Ladda upp is chosen when it is `simon_says`; a tile saves on change. */
  docMode?: DocMode;
  /** The tiles' state, when the caller owns it (Kom igång: its heading and Fortsätt follow the tile). */
  docPlace?: ReturnType<typeof useDocPlace>;
  /** The org's name (the automatic documents' folder is named after it). */
  orgName?: string;
  /** 0077: Doc access that could not be removed yet (the owner's Google grant lapsed), per owner. */
  stuckOwners?: { email: string; count: number }[];
}) {
  const t = useTranslations("onboarding.place");
  const own = useDocPlace(orgId, docMode);
  const { place, choose, status, moved } = docPlace ?? own;
  // The panel rises in only after a tile was changed: never on first load.
  const enter = moved ? "animate-step-in" : undefined;
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <DocPlaceTiles value={place} onChange={choose} uploadEnabled={uploadEnabled} label={t("label")} />
        <SaveState status={status} />
      </div>
      {place === "drive" && (
        <div key="drive" className={enter}>
          <MeetingFolderDetails
            {...{ orgId, folderName, folderSet, pickerEnabled, driveAccount, driveResult, from, stuckShares, team, orgName, stuckOwners }}
          />
        </div>
      )}
      {place === "upload" && uploadEnabled && (
        <div key="upload" className={enter}>
          {uploadPanel}
        </div>
      )}
    </div>
  );
}

/**
 * Google Drive's part of the documents' place: the automatic documents, or the meeting folder
 * (picked in the Google Picker, saved at once) and the förening's own Drive account (0070).
 * Inställningar shows it under the tiles; Kom igång behind "Hur funkar det?".
 */
export function MeetingFolderDetails({
  orgId,
  folderName,
  folderSet,
  pickerEnabled,
  driveAccount = null,
  driveResult = null,
  from = "installningar",
  stuckShares = 0,
  team = false,
  orgName,
  stuckOwners = [],
}: {
  orgId: string;
  folderName: string | null;
  folderSet: boolean;
  pickerEnabled: boolean;
  driveAccount?: DriveAccountView | null;
  driveResult?: DriveAccountResult | null;
  from?: "kom-igang" | "installningar";
  stuckShares?: number;
  team?: boolean;
  orgName?: string;
  stuckOwners?: { email: string; count: number }[];
}) {
  const folder = useMeetingFolderPicker(orgId);
  return (
    <FolderStep
      team={team}
      orgName={orgName}
      folderName={folderName}
      folderSet={folderSet}
      pickerEnabled={pickerEnabled}
      busy={folder.busy}
      message={folder.message}
      onPick={folder.pick}
      pickReady={folder.ready}
      drive={{ view: driveAccount, result: driveResult, stuckShares, stuckOwners, orgId, from, connect: connectDriveAccount, disconnect: disconnectDriveAccount }}
      exportOnly={from === "installningar"}
    />
  );
}

/** Röster (0081): everyone adds their own voice under Konto; the förening sees how many have. */
export function VoicesSetting({ count, total = null }: { count: number | null; total?: number | null }) {
  return <VoicesStep count={count} total={total} />;
}
