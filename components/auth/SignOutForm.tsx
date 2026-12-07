"use client";

import type { ComponentProps } from "react";
import { resetRealtime } from "@/lib/realtime/browser";
import { announceAccountChange } from "@/lib/ui/account-channel";

/**
 * The one form for leaving an account: "Logga ut" and "Byt konto" (any FormAction). Before the
 * action runs it drops every live listen on this tab (0099_realtime.sql), so nothing the old
 * account listened to keeps listening into the next one, and tells the other tabs to reload.
 */
export function SignOutForm({ onSubmit, ...props }: ComponentProps<"form">) {
  return (
    <form
      {...props}
      onSubmit={(e) => {
        resetRealtime();
        // Every other tab reloads too (lib/ui/account-channel.ts).
        announceAccountChange();
        onSubmit?.(e);
      }}
    />
  );
}
