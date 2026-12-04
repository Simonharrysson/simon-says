import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { ConfirmAction } from "@/components/ui/ConfirmAction";
import { IconTrash } from "@/components/ui/icons";
import { Panel } from "@/components/ui/Panel";
import { useOrgWords, type OrgDetailViewProps } from "@/components/views/OrgDetailView";
import { OrgFlag, OrgFlagsProvider } from "./OrgFlags";
import { SaveStatesProvider } from "./SaveState";
import { SettingsSections } from "./SettingsSections";

/**
 * The förening page's Inställningar tab (admins): every setting of the förening, each in exactly
 * one section. Kom igång renders the same editors (OrgDetailsForm's fields, OrgBoard,
 * MeetingFolderSetting, FormatCard, VoicesSetting) and links here once a step is done.
 */
export function OrgSettings(props: OrgDetailViewProps & { memberControls: Record<string, ReactNode>; rotateInvite: ReactNode }) {
  const { org, actions, boardList, memberControls, rotateInvite, detailsSettings, reopenKomIgang, formatCard, templatesSettings, folderSettings, calendarSettings, voiceSettings, languageSettings, summarySettings, groupSettings, modulesSettings, boardFromWebsite } = props;
  const t = useTranslations("org");
  const w = useOrgWords();
  const tasks = useTranslations("tasks.settings");
  const s = useTranslations("org.settings");
  const tpl = useTranslations("formats.templates");

  return (
    <OrgFlagsProvider org={org}>
      <SaveStatesProvider>
      <SettingsSections
        notice={props.settingsSection ?? null}
        moreOpen={props.moreFeaturesOpen}
        sections={{
          foreningen: (
            <>
              {detailsSettings && (
                <Panel title={s("detailsTitle")} titleId="details-title">
                  {detailsSettings}
                </Panel>
              )}
              {reopenKomIgang}
            </>
          ),
          styrelsen: (
            <>
              <Panel title={w("boardTitle")} titleId="board-title">
                <p className="-mt-2 mb-4 max-w-[68ch] text-sm text-ink-3">{t("boardText")}</p>
                {boardList?.(memberControls, rotateInvite)}
              </Panel>
            </>
          ),
          moten: (
            <>
              {templatesSettings && (
                <Panel title={tpl("title")} titleId="templates-title" id="mallar">
                  {templatesSettings}
                </Panel>
              )}
              {folderSettings && (
                <Panel title={s("folderTitle")} titleId="folder-title">
                  {folderSettings}
                </Panel>
              )}
              <Panel title={s("duringTitle")} titleId="during-title">
                <div className="flex max-w-[44rem] flex-col gap-5">
                  <OrgFlag name="require_task_fields" id="settings-tasks" title={tasks("label")}>
                    {tasks("hint")}
                  </OrgFlag>
                  {languageSettings}
                </div>
              </Panel>
              {voiceSettings && (
                <Panel title={s("voicesTitle")} titleId="voices-title">
                  {voiceSettings}
                </Panel>
              )}
              {/* Last: Google's answer streams in, and nothing below it can move when it does. */}
              {calendarSettings && <Panel>{calendarSettings}</Panel>}
            </>
          ),
          "efter-motet": summarySettings ? <Panel>{summarySettings}</Panel> : null,
          // Fler funktioner (closed by default, under the sections): what most organisations never
          // need. Each works as before; it is only out of the way.
          funktioner: (
            <>
              {/* Vem ser vilka möten? (with the Företag test choice) and Stadgar (0072). */}
              {modulesSettings}
              {/* Grupper (0054): who reports to whom. */}
              {groupSettings}
              {/* The stadgar module: formats and the learned format, a förening's. */}
              {formatCard}
              <Panel title={s("moreSwitchesTitle")} titleId="more-switches-title">
                <ul className="flex max-w-[44rem] flex-col divide-y divide-line">
                  <li className="py-4 first:pt-0 last:pb-0">
                    <OrgFlag name="share_transcript" id="settings-share" title={t("shareTranscript")}>
                      {t("shareTranscriptText")}
                    </OrgFlag>
                  </li>
                  {/* The growth loop (0067): the starter can still turn it off per meeting at Starta. A förening only (0072). */}
                  {props.inviteFlag !== false && (
                    <li className="py-4 first:pt-0 last:pb-0">
                      <OrgFlag name="invite_attendees" id="settings-invite-attendees" title={t("inviteAttendees")}>
                        {t("inviteAttendeesText")}
                      </OrgFlag>
                    </li>
                  )}
                  {/* The status page (0072: a förening only). */}
                  {props.statusFlag !== false && (
                    <li className="py-4 first:pt-0 last:pb-0">
                      <OrgFlag name="show_on_status" id="settings-status" title={t("showOnStatus")}>
                        {t("showOnStatusText")}
                      </OrgFlag>
                    </li>
                  )}
                </ul>
              </Panel>
              {/* "Hämta styrelsen från webbplatsen" (a förening's): only on a click here. */}
              {boardFromWebsite}
            </>
          ),
          radera: (
            <Panel title={w("deleteOrgTitle")} titleId="danger-title" className="shadow-[0_0_0_1px_color-mix(in_srgb,var(--red)_40%,var(--line))]">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <p className="max-w-[68ch] text-sm text-ink-3">{w("deleteOrgText")}</p>
                <ConfirmAction
                  action={actions.deleteOrg}
                  hidden={{ orgId: org.id }}
                  trigger={w("deleteOrg")}
                  triggerVariant="danger"
                  triggerSize="md"
                  triggerIcon={<IconTrash size={18} />}
                  title={t("deleteOrgConfirmTitle", { org: org.name })}
                  description={t("deleteOrgConfirmText")}
                  requireText={{
                    name: "confirmName",
                    value: org.name,
                    label: <>{t.rich("deleteOrgType", { org: org.name, strong: (chunks) => <strong>{chunks}</strong> })}</>,
                  }}
                  confirmLabel={t("deleteForever")}
                  pendingLabel={t("deleting")}
                />
              </div>
            </Panel>
          ),
        }}
      />
      </SaveStatesProvider>
    </OrgFlagsProvider>
  );
}
