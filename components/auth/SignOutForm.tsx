"use client";

import type { ComponentProps } from "react";
import { resetRealtime } from "@/lib/realtime/browser";

/**
 * The one form for leaving an account: "Logga ut" and "Byt konto" (any FormAction). Before the
 * action runs it drops every live listen on this tab (0099_realtime.sql), so nothing the old
 * account listened to keeps listening into the next one (the other tabs reload once it is done: lib/ui/account-channel.ts).
 */
export function SignOutForm({ onSubmit, ...props }: ComponentProps<"form">) {
  return (
    <form
      {...props}
      onSubmit={(e) => {
        resetRealtime();
        onSubmit?.(e);
      }}
    />
  );
}
