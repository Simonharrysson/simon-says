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
import { VoiceEnroll } from "@/components/views/VoiceEnroll";
import { voiceEnrolOn } from "@/lib/voice/on";
import { loadMyVoice } from "@/lib/voice/profile";
import { deleteMyVoiceAction, revokeConnectionAction, saveEmailPrefsAction, saveLocaleAction } from "./actions";
import { Fresh } from "@/components/views/Fresh";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("account"))("metaTitle") };
}

export default async function AccountPage({ searchParams }: { searchParams: Promise<{ fel?: string; kalender?: string; rost?: string }> }) {
  // Stamped before any read: a copy is never taken for newer than its data (Freshness.tsx).
  const renderedAt = Date.now();
  const db = await createSupabaseServerClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) redirect("/login");
  const [emailPrefs, { fel, kalender, rost }, calendarConnected, ai, myVoice] = await Promise.all([
    loadEmailPrefs({ userId: user.id }),
    searchParams,
    safeCalendarConnected(user.id),
    loadConnections(db),
    loadMyVoice(db),
  ]);
  // Din röst (Röster, 0081/0106): offered unless the kill switch is on; always to someone with a
  // voiceprint (to delete it, or record again after the model changed).
  const showVoice = voiceEnrolOn() || Boolean(myVoice?.enrolled || myVoice?.stale);
  // Kopplade AI-assistenter: for everyone while MCP is on, and for anyone who still has a connection.
  const showAi = mcpConfigured() || ai.connections.length > 0;
  return (
    <>
      <Fresh renderedAt={renderedAt} />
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
                    stale={Boolean(myVoice?.stale)}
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
    </>
  );
}
