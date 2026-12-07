import { createServerClient } from "@supabase/ssr";
import { APP_URL, e2eEnv } from "./env";
import { adminDb, ensureUser } from "./fixtures";

/**
 * A signed-in session for `email` as cookies for the app's host, without the test sign-in route
 * (that route is off in a production build, lib/e2e/guard.ts): a magic link made with the local
 * stack's service role, verified here, and stored the way @supabase/ssr stores it. Local Supabase
 * only (e2e/env.ts), so it can never mint a session anywhere real.
 */
export async function sessionCookies(email: string) {
  const env = e2eEnv();
  const admin = adminDb();
  await ensureUser(admin, email);
  const link = await admin.auth.admin.generateLink({ type: "magiclink", email });
  if (link.error) throw new Error(`sign-in link: ${link.error.message}`);
  const jar: { name: string; value: string }[] = [];
  const sb = createServerClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, {
    cookies: {
      getAll: () => jar,
      setAll: (set) => {
        for (const c of set) {
          const i = jar.findIndex((x) => x.name === c.name);
          if (i >= 0) jar.splice(i, 1);
          if (c.value) jar.push({ name: c.name, value: c.value });
        }
      },
    },
  });
  const { error } = await sb.auth.verifyOtp({ type: "magiclink", token_hash: link.data.properties!.hashed_token });
  if (error) throw new Error(`sign-in: ${error.message}`);
  const host = new URL(APP_URL).hostname;
  return jar.map((c) => ({ ...c, domain: host, path: "/", httpOnly: true, secure: false, sameSite: "Lax" as const }));
}
