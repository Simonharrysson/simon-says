-- 0092: a meeting's read-only share link (spec 2026-12-02 "The protocol lives in Simon Says" §4,
-- PR C). Numbered 0092 so it applies before 0093 (#118), which ships later. Additive only.
--
-- * One live link per meeting at most (partial unique index). "Sluta dela" sets revoked_at and
--   drops the encrypted copy at once; a new link after that is a new row with a new token, and the
--   old token stays dead (its row is kept, revoked, so it can never match a live link again).
-- * The token: 32 bytes from the server's CSPRNG (256 bits, base64url). Looked up by its sha256
--   (token_hash, unique). An AES-256-GCM copy under TOKEN_ENC_KEY (token_enc, lib/crypto.ts) lets
--   someone who may edit the protocol copy the same link again later; a dump of this table alone
--   gives no working link.
-- * Server-only: RLS on and no policies, nothing granted to anon or authenticated. Who may create,
--   copy and revoke is decided by the server (lib/share/links.ts: the protocol's edit rule, read
--   as the user so RLS decides who can see the meeting at all); the public page /p/<token> reads
--   with the service role (lib/share/public.ts) and shows only the protocol.
-- * Lookups by token are rate limited per IP through the existing fixed-window counter
--   (mcp_rate_take, 0060), keyed "share:<ip>"; the proxy answers 429 past it.
-- * A member who leaves or is removed (remove_member, leave_org, or any other delete of their
--   org_members row) takes their links in that org's meetings with them: a trigger revokes them in
--   the same transaction.
-- * The encrypted copy uses its own HKDF-derived key, with the meeting id as associated data
--   (lib/share/seal.ts).

create table public.meeting_share_links (
  id uuid primary key default gen_random_uuid(),
  meeting_id uuid not null references public.meetings (id) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  token_enc text check (token_enc is null or token_enc like 'v1:%'),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by uuid references auth.users (id) on delete set null,
  -- Optional end date (none is set today); a link past it no longer works.
  expires_at timestamptz,
  -- A revoked link keeps no way back to its token.
  constraint meeting_share_links_revoked_forgets check (revoked_at is null or token_enc is null)
);

create unique index meeting_share_links_one_live on public.meeting_share_links (meeting_id) where revoked_at is null;

alter table public.meeting_share_links enable row level security;
revoke all on table public.meeting_share_links from public, anon, authenticated;
grant select, insert, update, delete on table public.meeting_share_links to service_role;

-- Leaving or being removed revokes the links you made in that org's meetings, in the same transaction.
create function public.revoke_share_links_of_member()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  update public.meeting_share_links l
     set revoked_at = now(), revoked_by = null, token_enc = null
    from public.meetings m
   where m.id = l.meeting_id
     and m.org_id = old.org_id
     and l.created_by = old.user_id
     and l.revoked_at is null;
  return old;
end;
$$;
revoke all on function public.revoke_share_links_of_member() from public, anon, authenticated;

create trigger org_members_revoke_share_links
  after delete on public.org_members
  for each row execute function public.revoke_share_links_of_member();
