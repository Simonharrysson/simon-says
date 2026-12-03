-- Goals are made by people (spec 2026-12-02 "The protocol lives in Simon Says" §7, PR F).
--
-- Mål are written, edited, marked done and removed by the org's admins (the rule since 0028).
-- Simon Says no longer proposes a set of goals; it only suggests one after a meeting where someone
-- explicitly called something a goal ("vårt mål är …"), and nothing is added without a click.
--
-- * org_goals: `done_at` / `done_by` (an admin marked it done; never inferred) and
--   `from_meeting_id` (the goal came from a suggestion of that meeting: its source).
-- * set_org_goals (3-argument form, 0082): the same checks and identity rules; a goal saved again
--   now also keeps its done mark and its source meeting (it deletes and re-inserts the tier).
-- * set_org_goal_done: one goal done / not done (admins, the tier they see).
-- * goal_suggestions: one row per goal someone named in a meeting. Written only by the server
--   (add_goal_suggestions, service role) after the meeting's summary call. Read by the org's admins
--   who can see the meeting; accepted (accept_goal_suggestion) or dismissed
--   (dismiss_goal_suggestion) by them. Holds the goal's few words, never transcript text.
--
-- * Goals are never deleted by anything but an admin's own edit: removing imported protocols
--   (clear_history_protocols, 0082) no longer removes the 'admins' / user tiers, and an admin who
--   is demoted or leaves no longer takes their user tier with them (the 0082 trigger is dropped).
--   Such a tier stays stored; org_goal_tier only shows a user tier to that user while an admin.
--
-- Backward compatible: three nullable columns, a new table, new functions, replaced bodies for
-- set_org_goals and clear_history_protocols with the same signatures, arguments, checks and
-- return values, and one trigger dropped (it only deleted goals).
-- Existing goals are untouched (nothing marks them, nothing is deleted); old code reads the same.

-- ---------------------------------------------------------------------------------------------
-- org_goals

alter table public.org_goals
  add column done_at timestamptz,
  add column done_by uuid references auth.users on delete set null,
  add column from_meeting_id uuid references public.meetings on delete set null;

create or replace function public.set_org_goals(p_org_id uuid, p_goals jsonb, p_tier text)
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
  v_done_at timestamptz;
  v_done_by uuid;
  v_from uuid;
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
           'by', g.approved_by,
           'done_at', g.done_at,
           'done_by', g.done_by,
           'from', g.from_meeting_id) order by g.position), '[]'::jsonb)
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
    v_done_at := null;
    v_done_by := null;
    v_from := null;
    select (e ->> 'id')::uuid, (e ->> 'at')::timestamptz, (e ->> 'by')::uuid,
           (e ->> 'done_at')::timestamptz, (e ->> 'done_by')::uuid, (e ->> 'from')::uuid
      into v_id, v_at, v_by, v_done_at, v_done_by, v_from
      from jsonb_array_elements(v_prev) e
      where e ->> 'key' = lower(regexp_replace(v_title, '\s+', ' ', 'g'))
      limit 1;
    if v_id is not null then
      select coalesce(jsonb_agg(e), '[]'::jsonb) into v_prev
        from jsonb_array_elements(v_prev) e where e ->> 'id' <> v_id::text;
    end if;
    insert into public.org_goals (id, org_id, tier, position, title, why, approved_by, approved_at, done_at, done_by, from_meeting_id)
    values (coalesce(v_id, gen_random_uuid()), p_org_id, p_tier, v_pos, v_title, v_why, coalesce(v_by, auth.uid()), coalesce(v_at, now()), v_done_at, v_done_by, v_from);
    v_pos := v_pos + 1;
  end loop;
  return v_pos;
end;
$$;
revoke all on function public.set_org_goals(uuid, jsonb, text) from public, anon, authenticated;
grant execute on function public.set_org_goals(uuid, jsonb, text) to authenticated;

-- Admins only: marks one goal of the tier they see done (p_done) or not done. False when there is
-- no such goal.
create function public.set_org_goal_done(p_org_id uuid, p_goal_id uuid, p_done boolean)
returns boolean
language plpgsql volatile security definer set search_path = ''
as $$
begin
  if not public.is_org_admin(p_org_id) then
    raise exception 'only org admins can change goals' using errcode = '42501';
  end if;
  if p_done is null then
    raise exception 'done must be true or false' using errcode = '22023';
  end if;
  update public.org_goals
     set done_at = case when p_done then coalesce(done_at, now()) else null end,
         done_by = case when p_done then coalesce(done_by, auth.uid()) else null end
   where id = p_goal_id and org_id = p_org_id and tier = public.org_goal_tier(p_org_id);
  return found;
end;
$$;
revoke all on function public.set_org_goal_done(uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.set_org_goal_done(uuid, uuid, boolean) to authenticated;

-- Removing every imported protocol: the protocols only, never a goal (0082 also deleted the
-- goal tiers they fed; goals are people's now).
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
  return v_count;
end;
$$;

-- An admin demoted or gone: their user tier's goals stay stored (never deleted).
drop trigger org_members_drop_user_goals on public.org_members;
drop function public.org_members_drop_user_goals();

-- ---------------------------------------------------------------------------------------------
-- goal_suggestions

create table public.goal_suggestions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs on delete cascade,
  meeting_id uuid not null references public.meetings on delete cascade,
  title text not null check (length(btrim(title)) between 1 and 80),
  -- The title trimmed, spaces collapsed, lower case: one suggestion per goal and meeting.
  key text not null check (length(key) between 1 and 80),
  state text not null default 'open' check (state in ('open', 'added', 'dismissed')),
  created_at timestamptz not null default now(),
  decided_by uuid references auth.users on delete set null,
  decided_at timestamptz,
  unique (org_id, meeting_id, key)
);
create index goal_suggestions_org_idx on public.goal_suggestions (org_id, state, created_at desc);

alter table public.goal_suggestions enable row level security;
revoke all on table public.goal_suggestions from anon, authenticated, service_role;
grant select, insert, update, delete on table public.goal_suggestions to service_role;
grant select on table public.goal_suggestions to authenticated;
-- Admins only (they are the ones who add goals), and only for a meeting they can see: with groups
-- (0054) or Företag (0050) a suggestion must not reveal a meeting the admin may not open.
create policy goal_suggestions_select on public.goal_suggestions for select to authenticated
  using (public.is_org_admin(org_id) and public.can_see_meeting(meeting_id));

-- Service role only (the server, after the meeting's summary call): stores the goals someone named
-- in the meeting (`p_titles`: at most 3 strings). Skips a title the org already has as a goal (any
-- tier) or has dismissed before, and one already suggested for this meeting. Returns how many
-- were stored.
create function public.add_goal_suggestions(p_meeting_id uuid, p_titles jsonb)
returns integer
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_org uuid;
  v_title text;
  v_key text;
  v_count integer := 0;
begin
  if p_titles is null or jsonb_typeof(p_titles) <> 'array' or jsonb_array_length(p_titles) > 3 then
    raise exception 'titles must be an array of at most 3' using errcode = '22023';
  end if;
  select m.org_id into v_org from public.meetings m where m.id = p_meeting_id;
  if v_org is null then
    return 0;
  end if;
  for v_title in select btrim(value) from jsonb_array_elements_text(p_titles) loop
    v_key := lower(regexp_replace(v_title, '\s+', ' ', 'g'));
    if length(v_title) < 1 or length(v_title) > 80 then
      continue;
    end if;
    if exists (select 1 from public.org_goals g where g.org_id = v_org and lower(regexp_replace(btrim(g.title), '\s+', ' ', 'g')) = v_key)
       or exists (select 1 from public.goal_suggestions s where s.org_id = v_org and s.key = v_key and s.state = 'dismissed') then
      continue;
    end if;
    insert into public.goal_suggestions (org_id, meeting_id, title, key)
    values (v_org, p_meeting_id, v_title, v_key)
    on conflict (org_id, meeting_id, key) do nothing;
    if found then
      v_count := v_count + 1;
    end if;
  end loop;
  return v_count;
end;
$$;
revoke all on function public.add_goal_suggestions(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.add_goal_suggestions(uuid, jsonb) to service_role;

-- Admins who can see the meeting: "Lägg till". Adds the suggestion as the last goal of the tier
-- they see (with the meeting as its source) and marks it added, in one step. Returns the goal's
-- id; null when the tier already has 5 goals (nothing changes). A goal with the same title already
-- there: that goal's id, and the suggestion is marked added. Only an open suggestion (22023 else).
create function public.accept_goal_suggestion(p_suggestion_id uuid)
returns uuid
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_s public.goal_suggestions%rowtype;
  v_tier text;
  v_id uuid;
  v_count integer;
  v_pos smallint;
begin
  select * into v_s from public.goal_suggestions where id = p_suggestion_id;
  if not found or not public.is_org_admin(v_s.org_id) or not public.can_see_meeting(v_s.meeting_id) then
    raise exception 'only org admins can add goals' using errcode = '42501';
  end if;
  perform 1 from public.orgs o where o.id = v_s.org_id for update;
  -- Decided already (added, or dismissed with "Inte nu"): never added (again) here.
  if (select s.state from public.goal_suggestions s where s.id = v_s.id) <> 'open' then
    raise exception 'suggestion already decided' using errcode = '22023';
  end if;
  v_tier := public.org_goal_tier(v_s.org_id);
  select g.id into v_id from public.org_goals g
   where g.org_id = v_s.org_id and g.tier = v_tier and lower(regexp_replace(btrim(g.title), '\s+', ' ', 'g')) = v_s.key
   limit 1;
  if v_id is null then
    select count(*), coalesce(max(g.position) + 1, 0) into v_count, v_pos
      from public.org_goals g where g.org_id = v_s.org_id and g.tier = v_tier;
    if v_count >= 5 then
      return null;
    end if;
    insert into public.org_goals (org_id, tier, position, title, approved_by, from_meeting_id)
    values (v_s.org_id, v_tier, v_pos, btrim(v_s.title), auth.uid(), v_s.meeting_id)
    returning id into v_id;
  end if;
  update public.goal_suggestions set state = 'added', decided_by = auth.uid(), decided_at = now() where id = v_s.id;
  return v_id;
end;
$$;
revoke all on function public.accept_goal_suggestion(uuid) from public, anon, authenticated;
grant execute on function public.accept_goal_suggestion(uuid) to authenticated;

-- Admins who can see the meeting: "Inte nu". The same goal is not suggested again. False when
-- the suggestion was already decided.
create function public.dismiss_goal_suggestion(p_suggestion_id uuid)
returns boolean
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_s public.goal_suggestions%rowtype;
begin
  select * into v_s from public.goal_suggestions where id = p_suggestion_id;
  if not found or not public.is_org_admin(v_s.org_id) or not public.can_see_meeting(v_s.meeting_id) then
    raise exception 'only org admins can dismiss suggestions' using errcode = '42501';
  end if;
  update public.goal_suggestions set state = 'dismissed', decided_by = auth.uid(), decided_at = now()
   where id = v_s.id and state = 'open';
  return found;
end;
$$;
revoke all on function public.dismiss_goal_suggestion(uuid) from public, anon, authenticated;
grant execute on function public.dismiss_goal_suggestion(uuid) to authenticated;
