-- 0105: the server may use desktop_auth_codes (fix for 0103).
--
-- 0103 created the table with RLS on and revoked anon/authenticated, meaning "the service role
-- only", but never granted the service role anything. Locally (and in CI) the default privileges
-- grant it, so every test passed; on prod they don't, so minting a code failed with
-- "permission denied for table desktop_auth_codes" and "Logga in i appen" never worked.
-- The server's code paths (lib/desktop/auth.ts) insert, select (via delete … returning) and delete.
--
-- Additive and backward compatible: one grant to the service role. anon and authenticated stay
-- revoked, RLS stays on with no policies.

grant select, insert, delete on table public.desktop_auth_codes to service_role;
