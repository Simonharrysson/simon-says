-- 0103: the desktop app (docs/superpowers/plans/2026-12-06-desktop-app.md, phase 1).
--
-- * desktop_auth_codes: one-time sign-in codes for the Mac app. Google refuses embedded web views,
--   so the app opens the system browser at /appen/logga-in; the signed-in person confirms; the
--   site mints a code bound to that user and the app's PKCE challenge (SHA-256 of a verifier only
--   the app holds) and hands it to the app as simonsays://auth?code=…. The app redeems it on our
--   origin with the verifier (POST /api/desktop/auth/redeem). Only the code's SHA-256 is stored;
--   a code lives at most 120 s and is spent by one DELETE … RETURNING (single use, atomic).
--   RLS on with no policies and no grants: the service role only.
-- * storage bucket `desktop`: the app's update files (dmg, zip, latest-mac.yml) for
--   electron-updater's generic provider. Public read (the files are the public app), no write
--   policy: only the service role (desktop/scripts/publish.mjs) uploads.
--
-- Additive and backward compatible: a new table and a new bucket. Old code never reads them.

create table public.desktop_auth_codes (
  code_hash text primary key check (code_hash ~ '^[0-9a-f]{64}$'),
  user_id uuid not null references auth.users (id) on delete cascade,
  code_challenge text not null check (code_challenge ~ '^[A-Za-z0-9_-]{43}$'),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  check (expires_at <= created_at + interval '120 seconds')
);

create index desktop_auth_codes_expires_at on public.desktop_auth_codes (expires_at);

alter table public.desktop_auth_codes enable row level security;
revoke all on public.desktop_auth_codes from anon, authenticated;

-- Spent or expired codes are dead weight: the mint removes expired ones (service role only).
create function public.desktop_auth_codes_sweep()
returns void
language sql security definer set search_path = ''
as $$
  delete from public.desktop_auth_codes where expires_at < now();
$$;

revoke all on function public.desktop_auth_codes_sweep() from public, anon, authenticated;
grant execute on function public.desktop_auth_codes_sweep() to service_role;

insert into storage.buckets (id, name, public)
values ('desktop', 'desktop', true)
on conflict (id) do update set public = true;

-- No storage.objects policy for `desktop`: signed-in users and anon can neither list, write nor
-- delete there; public reads go through /storage/v1/object/public/desktop/<file>.
