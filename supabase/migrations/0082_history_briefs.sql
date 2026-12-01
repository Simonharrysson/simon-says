-- Briefs from meeting history: per customer or subject, what a well-informed colleague would tell
-- you before you meet them (lib/history/briefs*.ts). Strictly additive:
-- - history_protocols.subject: the counterpart or main subject of an imported meeting ("Revelo",
--   "Skatteverket"), read by the extraction; null for rows imported before this and when unclear.
--   Set by a small function so save_history_protocol[_as] keep their signatures.
-- - history_briefs: one row per (org, user). A brief is built with the viewer's own client, so it
--   only ever holds what that viewer may read (RLS, the tree, Företag customers), and only that
--   viewer reads it back.
-- - history_brief_claims: at most 8 brief builds per user and org per 24 h (one Claude call each).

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
  user_id uuid not null references auth.users on delete cascade,
  -- Hash of the history the briefs were built from: a different one means they are out of date.
  basis text not null check (length(basis) between 8 and 80),
  briefs jsonb not null check (jsonb_typeof(briefs) = 'array' and pg_column_size(briefs) <= 200000),
  generated_at timestamptz not null default now(),
  primary key (org_id, user_id)
);

alter table public.history_briefs enable row level security;
revoke all on table public.history_briefs from anon, authenticated, service_role;
grant select, insert, update, delete on table public.history_briefs to service_role;
grant select on table public.history_briefs to authenticated;
create policy history_briefs_select on public.history_briefs for select to authenticated
  using (user_id = (select auth.uid()) and public.is_org_member(org_id));

create table public.history_brief_claims (
  id bigint generated always as identity primary key,
  org_id uuid not null references public.orgs on delete cascade,
  user_id uuid not null references auth.users on delete cascade,
  at timestamptz not null default now()
);
create index history_brief_claims_idx on public.history_brief_claims (org_id, user_id, at desc);
alter table public.history_brief_claims enable row level security;
revoke all on table public.history_brief_claims from anon, authenticated, service_role;
grant select, insert, update, delete on table public.history_brief_claims to service_role;

-- Members: claims one brief build. True = go ahead; false = one is already running (2 min) or
-- the 8 per 24 h are used up.
create function public.claim_history_brief(p_org_id uuid)
returns boolean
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
  if exists (select 1 from public.history_brief_claims
              where org_id = p_org_id and user_id = v_uid and at > now() - interval '2 minutes') then
    return false;
  end if;
  select count(*) into v_count from public.history_brief_claims
   where org_id = p_org_id and user_id = v_uid and at > now() - interval '24 hours';
  if v_count >= 8 then
    return false;
  end if;
  insert into public.history_brief_claims (org_id, user_id) values (p_org_id, v_uid);
  return true;
end;
$$;
revoke all on function public.claim_history_brief(uuid) from public, anon, authenticated;
grant execute on function public.claim_history_brief(uuid) to authenticated;

-- Members: stores the caller's own briefs (built with their own client from what they may read).
create function public.save_history_briefs(p_org_id uuid, p_basis text, p_briefs jsonb)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null or not public.is_org_member(p_org_id) then
    raise exception 'members only' using errcode = '42501';
  end if;
  if p_briefs is null or jsonb_typeof(p_briefs) <> 'array' or jsonb_array_length(p_briefs) > 12 then
    raise exception 'briefs must be an array of at most 12' using errcode = '22023';
  end if;
  insert into public.history_briefs (org_id, user_id, basis, briefs, generated_at)
  values (p_org_id, v_uid, p_basis, p_briefs, now())
  on conflict (org_id, user_id) do update set basis = excluded.basis, briefs = excluded.briefs, generated_at = excluded.generated_at;
end;
$$;
revoke all on function public.save_history_briefs(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.save_history_briefs(uuid, text, jsonb) to authenticated;
