-- "Vem ska se det här?" (2026-12-01): the admin who imports old protocols ("Läs in gamla
-- protokoll", Drive or files) picks ONE audience for the batch: 'me' (only the importer),
-- 'admins' (the org's admins) or 'org' (every member). Replaces the blanket rule of 0074 (tree on
-- → admins only) for new imports; rows from before keep that rule (audience null = legacy).
--
-- * history_protocols.audience: null for rows imported before this migration.
-- * history_import_jobs.audience: the job's choice, set by the server when the job is created;
--   the job's items and the import cron save with it (null on jobs from before → legacy rows).
-- * history_can_read(org, audience, imported_by): the one read rule. history_items follow their
--   protocol (no column of their own).
-- * save_history_protocol / save_history_protocol_as: new overloads with p_audience (validated),
--   wrapping the 0032/0036 functions. The old signatures stay (deployed code calls them).
-- * org_goals.tier: goals inherit the audience of the history they came from. 'alla' (from
--   protocols every member reads: the only tier before 0082, the default), 'admins' (from Alla +
--   Admins), 'user:<id>' (from that user's own "Bara jag" imports too). A viewer reads ONE set:
--   their own user tier if it exists, else the admins tier if they are an admin and it exists,
--   else alla (org_goal_tier). set_org_goals gets a p_tier overload; the old signature writes
--   'alla' and no longer touches the other tiers. A user tier lives only while its user is an
--   admin of the org: demotion, leaving the org and account deletion (org_members cascades from
--   auth.users) remove it (org_members_drop_user_goals); the next proposal builds it again.
--   Shared artefacts (the agenda Doc, prepared agendas, a meeting's start) read the 'alla' tier
--   and protocols every member reads only (the app; lib/history/audience.ts).
-- Additive: nullable/defaulted columns, new functions, the select policies widened to the new
-- rule (null rows and existing goals read exactly as before).

alter table public.history_protocols
  add column audience text check (audience is null or audience in ('me', 'admins', 'org'));
alter table public.history_import_jobs
  add column audience text check (audience is null or audience in ('me', 'admins', 'org'));

-- Who may read an imported protocol (and its items). Legacy rows (null): every member while the
-- tree is off; with it on, admins only (0074).
create function public.history_can_read(p_org_id uuid, p_audience text, p_imported_by uuid)
returns boolean
language sql stable set search_path = ''
as $$
  select case p_audience
    when 'org' then public.is_org_member(p_org_id)
    when 'admins' then public.is_org_admin(p_org_id)
    when 'me' then p_imported_by is not null and p_imported_by = auth.uid() and public.is_org_member(p_org_id)
    else public.is_org_admin(p_org_id) or (public.is_org_member(p_org_id) and not public.org_has_tree(p_org_id))
  end;
$$;
revoke all on function public.history_can_read(uuid, text, uuid) from public, anon;
grant execute on function public.history_can_read(uuid, text, uuid) to authenticated, service_role;

drop policy history_protocols_select on public.history_protocols;
drop policy history_items_select on public.history_items;
create policy history_protocols_select on public.history_protocols for select to authenticated
  using (public.history_can_read(org_id, audience, imported_by));
-- An item is readable exactly when its protocol is (the subquery runs under the protocols' policy).
create policy history_items_select on public.history_items for select to authenticated
  using (exists (select 1 from public.history_protocols p where p.id = protocol_id));

-- Admins only (the 0032 function checks): saves one imported protocol with its audience.
create function public.save_history_protocol(
  p_org_id uuid,
  p_drive_file_id text,
  p_section smallint,
  p_sections smallint,
  p_meeting_date date,
  p_date_from text,
  p_items jsonb,
  p_audience text
)
returns uuid
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_id uuid;
begin
  if p_audience is null or p_audience not in ('me', 'admins', 'org') then
    raise exception 'bad audience' using errcode = '22023';
  end if;
  v_id := public.save_history_protocol(p_org_id, p_drive_file_id, p_section, p_sections, p_meeting_date, p_date_from, p_items);
  update public.history_protocols set audience = p_audience where id = v_id;
  return v_id;
end;
$$;
revoke all on function public.save_history_protocol(uuid, text, smallint, smallint, date, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.save_history_protocol(uuid, text, smallint, smallint, date, text, jsonb, text) to authenticated;

-- Service role only (the import cron): save_history_protocol_as with the job's audience.
create function public.save_history_protocol_as(
  p_org_id uuid,
  p_imported_by uuid,
  p_drive_file_id text,
  p_section smallint,
  p_sections smallint,
  p_meeting_date date,
  p_date_from text,
  p_items jsonb,
  p_audience text
)
returns uuid
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_id uuid;
begin
  if p_audience is null or p_audience not in ('me', 'admins', 'org') then
    raise exception 'bad audience' using errcode = '22023';
  end if;
  v_id := public.save_history_protocol_as(p_org_id, p_imported_by, p_drive_file_id, p_section, p_sections, p_meeting_date, p_date_from, p_items);
  update public.history_protocols set audience = p_audience where id = v_id;
  return v_id;
end;
$$;
revoke all on function public.save_history_protocol_as(uuid, uuid, text, smallint, smallint, date, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.save_history_protocol_as(uuid, uuid, text, smallint, smallint, date, text, jsonb, text) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Goals per audience tier.

alter table public.org_goals
  add column tier text not null default 'alla'
    check (tier in ('alla', 'admins') or tier ~ '^user:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$');
alter table public.org_goals drop constraint org_goals_org_id_position_key;
alter table public.org_goals add constraint org_goals_org_tier_position_key unique (org_id, tier, position);

-- The one goal set the caller reads in the org (security definer: it looks at every tier's rows).
create function public.org_goal_tier(p_org_id uuid)
returns text
language sql stable security definer set search_path = ''
as $$
  select case
    -- A user tier is built by an admin (from Alla + Admins + their own imports): read only while
    -- they still are one (demotion also removes it, below).
    when auth.uid() is not null
     and public.is_org_admin(p_org_id)
     and exists (select 1 from public.org_goals g where g.org_id = p_org_id and g.tier = 'user:' || auth.uid()::text)
      then 'user:' || auth.uid()::text
    when public.is_org_admin(p_org_id)
     and exists (select 1 from public.org_goals g where g.org_id = p_org_id and g.tier = 'admins')
      then 'admins'
    else 'alla'
  end;
$$;
revoke all on function public.org_goal_tier(uuid) from public, anon;
grant execute on function public.org_goal_tier(uuid) to authenticated;

drop policy org_goals_select on public.org_goals;
create policy org_goals_select on public.org_goals for select to authenticated
  using (public.is_org_member(org_id) and tier = public.org_goal_tier(org_id));

-- Admins only: replaces the goals of ONE tier (0042's identity rules within the tier). An admin
-- writes 'alla', 'admins' or their own user tier, never another user's.
create function public.set_org_goals(p_org_id uuid, p_goals jsonb, p_tier text)
returns integer
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_goal jsonb;
  v_title text;
  v_why text;
  v_pos smallint := 0;
  v_prev jsonb;
  v_id uuid;
  v_at timestamptz;
  v_by uuid;
begin
  if not public.is_org_admin(p_org_id) then
    raise exception 'only org admins can set goals' using errcode = '42501';
  end if;
  if p_tier is null or not (p_tier in ('alla', 'admins') or p_tier = 'user:' || auth.uid()::text) then
    raise exception 'bad tier' using errcode = '22023';
  end if;
  if p_goals is null or jsonb_typeof(p_goals) <> 'array' or jsonb_array_length(p_goals) > 5 then
    raise exception 'goals must be an array of at most 5' using errcode = '22023';
  end if;
  perform 1 from public.orgs o where o.id = p_org_id for update;
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', g.id,
           'key', lower(regexp_replace(btrim(g.title), '\s+', ' ', 'g')),
           'at', g.approved_at,
           'by', g.approved_by) order by g.position), '[]'::jsonb)
    into v_prev
    from public.org_goals g where g.org_id = p_org_id and g.tier = p_tier;
  delete from public.org_goals where org_id = p_org_id and tier = p_tier;
  for v_goal in select value from jsonb_array_elements(p_goals) loop
    if jsonb_typeof(v_goal) <> 'object' or jsonb_typeof(v_goal -> 'title') is distinct from 'string' then
      raise exception 'each goal needs a title' using errcode = '22023';
    end if;
    v_title := btrim(v_goal ->> 'title');
    v_why := nullif(btrim(coalesce(v_goal ->> 'why', '')), '');
    v_id := null;
    v_at := null;
    v_by := null;
    select (e ->> 'id')::uuid, (e ->> 'at')::timestamptz, (e ->> 'by')::uuid
      into v_id, v_at, v_by
      from jsonb_array_elements(v_prev) e
      where e ->> 'key' = lower(regexp_replace(v_title, '\s+', ' ', 'g'))
      limit 1;
    if v_id is not null then
      select coalesce(jsonb_agg(e), '[]'::jsonb) into v_prev
        from jsonb_array_elements(v_prev) e where e ->> 'id' <> v_id::text;
    end if;
    insert into public.org_goals (id, org_id, tier, position, title, why, approved_by, approved_at)
    values (coalesce(v_id, gen_random_uuid()), p_org_id, p_tier, v_pos, v_title, v_why, coalesce(v_by, auth.uid()), coalesce(v_at, now()));
    v_pos := v_pos + 1;
  end loop;
  return v_pos;
end;
$$;
revoke all on function public.set_org_goals(uuid, jsonb, text) from public, anon, authenticated;
grant execute on function public.set_org_goals(uuid, jsonb, text) to authenticated;

-- The old signature (deployed code): the whole org's goals, i.e. the 'alla' tier only.
create or replace function public.set_org_goals(p_org_id uuid, p_goals jsonb)
returns integer
language plpgsql volatile security definer set search_path = ''
as $$
begin
  return public.set_org_goals(p_org_id, p_goals, 'alla');
end;
$$;

-- Removing every imported protocol also removes the goal tiers they fed (only 'alla' stays: its
-- goals may come from Simon Says' own meetings too).
create or replace function public.clear_history_protocols(p_org_id uuid)
returns integer
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_count integer;
begin
  if not public.is_org_admin(p_org_id) then
    raise exception 'only org admins can remove imported protocols' using errcode = '42501';
  end if;
  delete from public.history_protocols where org_id = p_org_id;
  get diagnostics v_count = row_count;
  delete from public.org_goals where org_id = p_org_id and tier <> 'alla';
  return v_count;
end;
$$;

-- A user tier holds Admins-derived content: it goes when its user stops being an admin of the org
-- (demoted, removed, or their account deleted). The next proposal builds it again for their role.
create function public.org_members_drop_user_goals()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'DELETE' or (old.role = 'admin' and new.role is distinct from 'admin') then
    delete from public.org_goals where org_id = old.org_id and tier = 'user:' || old.user_id::text;
  end if;
  return null;
end;
$$;
revoke all on function public.org_members_drop_user_goals() from public, anon, authenticated;
create trigger org_members_drop_user_goals
  after update of role or delete on public.org_members
  for each row execute function public.org_members_drop_user_goals();
