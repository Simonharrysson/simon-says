-- Briefs from meeting history: per customer or subject, what a well-informed colleague would tell
-- you before you meet them (lib/history/briefs*.ts). Strictly additive:
-- - history_protocols.subject: the counterpart or main subject of an imported meeting ("Revelo",
--   "Skatteverket"), read by the extraction; null for rows imported before this and when unclear.
--   Set by a small function so save_history_protocol[_as] keep their signatures.
-- - history_briefs: one row per (org, audience TIER), like the imports' audience (0082):
--   'alla' is built only from what every member reads, 'admins' adds what admins read,
--   'user:<id>' adds that user's own "Bara jag" imports. The server picks the most specific tier
--   the viewer is entitled to, builds it with the viewer's own client and stores it with the
--   service role (a member can never write what others read). Members read the tiers they are
--   entitled to (RLS).
-- - history_brief_claims: one build per org at a time (2 min) and at most 12 per org per 24 h,
--   since the Claude cap is shared with live notes.

alter table public.history_protocols
  add column subject text check (subject is null or length(btrim(subject)) between 1 and 80);

-- Admins (the direct import and the upload; the batch path writes with the service role).
create function public.set_history_protocol_subject(p_org_id uuid, p_protocol_id uuid, p_subject text)
returns boolean
language plpgsql volatile security definer set search_path = ''
as $$
begin
  if not public.is_org_admin(p_org_id) then
    raise exception 'only org admins can change imported protocols' using errcode = '42501';
  end if;
  update public.history_protocols
     set subject = nullif(left(btrim(coalesce(p_subject, '')), 80), '')
   where id = p_protocol_id and org_id = p_org_id;
  return found;
end;
$$;
revoke all on function public.set_history_protocol_subject(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.set_history_protocol_subject(uuid, uuid, text) to authenticated;

create table public.history_briefs (
  org_id uuid not null references public.orgs on delete cascade,
  tier text not null check (tier in ('alla', 'admins') or tier ~ '^user:[0-9a-f-]{36}$'),
  -- Hash of the history the briefs were built from: a different one means they are out of date.
  basis text not null check (length(basis) between 8 and 80),
  briefs jsonb not null check (jsonb_typeof(briefs) = 'array' and jsonb_array_length(briefs) <= 12 and pg_column_size(briefs) <= 200000),
  generated_at timestamptz not null default now(),
  primary key (org_id, tier)
);

alter table public.history_briefs enable row level security;
revoke all on table public.history_briefs from anon, authenticated, service_role;
grant select, insert, update, delete on table public.history_briefs to service_role;
grant select on table public.history_briefs to authenticated;
create policy history_briefs_select on public.history_briefs for select to authenticated
  using (
    public.is_org_member(org_id)
    and (
      tier = 'alla'
      or (tier = 'admins' and public.is_org_admin(org_id))
      or tier = 'user:' || (select auth.uid())::text
    )
  );

create table public.history_brief_claims (
  id bigint generated always as identity primary key,
  org_id uuid not null references public.orgs on delete cascade,
  user_id uuid references auth.users on delete set null,
  at timestamptz not null default now()
);
create index history_brief_claims_idx on public.history_brief_claims (org_id, at desc);
alter table public.history_brief_claims enable row level security;
revoke all on table public.history_brief_claims from anon, authenticated, service_role;
grant select, insert, update, delete on table public.history_brief_claims to service_role;

-- Members: claims one brief build. 'ok' = go ahead; 'busy' = one started in the org less than
-- 2 minutes ago; 'limit' = the org's 12 per 24 h are used up.
create function public.claim_history_brief(p_org_id uuid)
returns text
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_count integer;
begin
  if v_uid is null or not public.is_org_member(p_org_id) then
    raise exception 'members only' using errcode = '42501';
  end if;
  perform 1 from public.orgs o where o.id = p_org_id for update;
  delete from public.history_brief_claims where org_id = p_org_id and at < now() - interval '2 days';
  if exists (select 1 from public.history_brief_claims where org_id = p_org_id and at > now() - interval '2 minutes') then
    return 'busy';
  end if;
  select count(*) into v_count from public.history_brief_claims where org_id = p_org_id and at > now() - interval '24 hours';
  if v_count >= 12 then
    return 'limit';
  end if;
  insert into public.history_brief_claims (org_id, user_id) values (p_org_id, v_uid);
  return 'ok';
end;
$$;
revoke all on function public.claim_history_brief(uuid) from public, anon, authenticated;
grant execute on function public.claim_history_brief(uuid) to authenticated;
