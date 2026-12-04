import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { signOut } from "@/app/login/actions";
import { AccountView } from "@/components/views/AccountView";
import { CalendarConnect } from "@/components/calendar/CalendarConnect";
import { calendarResult } from "@/lib/calendar/events";
import { safeCalendarConnected } from "@/lib/calendar/load";
import { disconnectCalendar, requestCalendarAccess } from "../calendar-actions";
import { loadEmailPrefs } from "@/lib/email/prefs";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { AiConnections } from "@/components/views/AiConnections";
import { loadConnections } from "@/lib/mcp/account";
import { mcpConfigured } from "@/lib/mcp/deps";
import { resourceUri } from "@/lib/mcp/oauth";
import { appOrigin } from "@/lib/origin";
import { loadMyBriefForeningar } from "@/lib/brief/prefs";
import { VoiceEnroll } from "@/components/views/VoiceEnroll";
import { getEnv } from "@/lib/env";
import { loadMyVoice } from "@/lib/voice/profile";
import { deleteMyVoiceAction, revokeConnectionAction, saveBriefForeningarAction, saveEmailPrefsAction, saveLocaleAction } from "./actions";
import { briefsPossible } from "@/lib/brief/run";
import { loadBriefUser } from "@/lib/brief/store";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("account"))("metaTitle") };
}

export default async function AccountPage({ searchParams }: { searchParams: Promise<{ fel?: string; kalender?: string; rost?: string }> }) {
  const db = await createSupabaseServerClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) redirect("/login");
  const [emailPrefs, { fel, kalender, rost }, calendarConnected, briefForeningar, ai, myVoice, briefUser] = await Promise.all([
    loadEmailPrefs({ userId: user.id }),
    searchParams,
    safeCalendarConnected(user.id),
    loadMyBriefForeningar(db, user.id),
    loadConnections(db),
    loadMyVoice(db),
    // "Inför möten" only where it can fire (PR E: customer briefs are gone). A read failure: shown.
    loadBriefUser(user.id).catch(() => undefined),
  ]);
  // Din röst (Röster, 0081): offered once pyannote is configured; always to someone enrolled (to delete).
  const showVoice = Boolean(getEnv().PYANNOTE_API_KEY) || Boolean(myVoice?.enrolled);
  // Kopplade AI-assistenter: for everyone while MCP is on, and for anyone who still has a connection.
  const showAi = mcpConfigured() || ai.connections.length > 0;
  return (
    <AccountView
      userId={user.id}
      openSections={[
        ...(kalender ? (["kalender"] as const) : []),
        ...(fel === "aterkalla" ? (["ai"] as const) : []),
        ...(rost || fel === "rost" ? (["rost"] as const) : []),
      ]}
      email={user.email ?? ""}
      signOut={signOut}
      emailPrefs={emailPrefs}
      saveEmailPrefs={saveEmailPrefsAction}
      briefForeningar={{ initial: briefForeningar, save: saveBriefForeningarAction }}
      briefsOffered={briefUser === undefined || (briefUser !== null && briefsPossible(briefUser))}
      saveLocale={saveLocaleAction}
      localeFailed={fel === "sprak"}
      ai={
        showAi
          ? {
              connected: ai.connections.length,
              node: (
                <AiConnections
                  connections={ai.connections}
                  revoke={revokeConnectionAction}
                  revokeFailed={fel === "aterkalla"}
                  mcpUrl={resourceUri(appOrigin())}
                />
              ),
            }
          : undefined
      }
      voice={
        showVoice
          ? {
              enrolled: Boolean(myVoice?.enrolled),
              node: (
                <VoiceEnroll
                  enrolledAt={myVoice?.enrolled ? myVoice.createdAt : null}
                  loadFailed={myVoice === null}
                  deleteVoice={deleteMyVoiceAction}
                  deleted={rost === "borttagen"}
                  deleteFailed={fel === "rost"}
                />
              ),
            }
          : undefined
      }
      calendar={{
        connected: calendarConnected,
        node: (
          <CalendarConnect
            connected={calendarConnected}
            connect={requestCalendarAccess}
            disconnect={disconnectCalendar}
            back="/installningar"
            result={calendarResult(kalender)}
          />
        ),
      }}
    />
  );
}
