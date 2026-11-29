-- 0075: "Leder tillsammans" (Simon 2026-11-28): several people share ONE box at a level. They
-- co-lead one team: the heads below report to the box, and everyone in the box sees everything
-- below, exactly as a single head does today.
--
-- The visibility rule is NOT changed, and needs no change: foretag_rule (0050) is about groups and
-- depth only. A head's rights come from sitting in their team's PARENT group (0062: "a head sits at
-- the parent node's level"), never from groups.head_person_id, which no predicate, handoff,
-- reconcile, brief, Förbered or customer query reads (only the tree writers of 0062/0063 do). So
-- the whole feature is one invariant, kept by every writer here under lock_people_tree:
--
--   every head of a team sits in that team's parent group.
--
-- A co-head therefore has exactly a head's rights, and nobody else gains anything: nobody is moved
-- up or down by this migration, no group changes depth, and the backfill adds only one row per
-- existing head (the head they already are).
--
-- Data, additive and backward compatible with deployed v1:
-- * group_heads(group_id, person_id): every head of a team, the first one included. A person heads
--   at most one team (unique person_id). Readable by the org's members (like groups), written only
--   by the functions below (security definer), never by a client.
-- * groups.head_person_id stays, as the box's FIRST head (oldest row): deployed code reads it
--   ("Simons team", the manager of a team's people) and keeps working. A trigger keeps it equal to
--   the oldest remaining head; when the last head goes it is left as it was (as today).
--
-- Rules (set_co_head, leave_co_head, set_manager, people_tree_place, tidy_team, archive):
-- * "Leder tillsammans med A" (set_co_head): B joins A's team as a head and sits where A sits.
--   A must be in the tree. B may not lead a team of their own with people in it ('has_reports'),
--   is taken out of another box they were in (that box keeps its other heads).
-- * "Rapporterar till X" for anyone in a box moves the WHOLE box (every head and the team): a box
--   has one manager. Reporting to a head of your own box is refused ('cycle'). To the top: the
--   whole box too. Out of the tree ('none'): only that person, who leaves the box first.
-- * "Lämna" (leave_co_head): the person stops being a head and stays where they sit (they report
--   to the box's manager). The others are untouched. The last head can't leave ('last_head'): a
--   single head behaves as today.
-- * A team with two or more heads is never tidied away, even with nobody in it (the box stays).
-- * The old group RPCs (set_person_group, place_member for an existing row) refuse to move one
--   head of a box on their own ('co_head', false/null to the caller): leave the box first.
-- * Anything that moves a head away from the team's parent group outside these functions (an
--   unlink clearing the place, 0054) takes them out of the box when others remain, so the
--   invariant holds whoever writes people.group_id.
-- * Archiving a team removes its head rows (a person can head a new team later).

-- ---------------------------------------------------------------------------------------------
-- The table

create table public.group_heads (
  group_id uuid not null references public.groups (id) on delete cascade,
  person_id uuid not null references public.people (id) on delete cascade,
  -- clock_timestamp: two heads added in one transaction still have an order.
  created_at timestamptz not null default clock_timestamp(),
  primary key (group_id, person_id)
);
-- One team per head (0062's groups_one_team_per_head, now for every head of a box).
create unique index group_heads_one_team_per_person on public.group_heads (person_id);

alter table public.group_heads enable row level security;
revoke all on table public.group_heads from anon, authenticated, service_role;
grant select, insert, update, delete on table public.group_heads to service_role;
grant select on table public.group_heads to authenticated;
create policy group_heads_select on public.group_heads for select to authenticated
  using (exists (select 1 from public.groups g where g.id = group_heads.group_id and public.is_org_member(g.org_id)));

-- A head is a person of the team's own org, and only of an active team.
create function public.group_heads_check()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.groups g join public.people p on p.org_id = g.org_id
    where g.id = new.group_id and p.id = new.person_id and g.archived_at is null
  ) then
    raise exception 'group_heads: not a person of this team''s org' using errcode = '22023';
  end if;
  return new;
end;
$$;
revoke all on function public.group_heads_check() from public, anon, authenticated;

create trigger group_heads_check
  before insert or update on public.group_heads
  for each row execute function public.group_heads_check();

-- head_person_id: kept while that person is still a head; else the oldest remaining head (deployed
-- code reads it). None left: unchanged.
create function public.group_heads_sync()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_group uuid := coalesce(new.group_id, old.group_id);
  v_first uuid;
begin
  if exists (
    select 1 from public.groups g join public.group_heads h on h.group_id = g.id and h.person_id = g.head_person_id
    where g.id = v_group
  ) then
    return null;
  end if;
  select h.person_id into v_first from public.group_heads h
  where h.group_id = v_group
  order by h.created_at, h.person_id
  limit 1;
  if v_first is not null then
    update public.groups g set head_person_id = v_first
    where g.id = v_group and g.archived_at is null and g.head_person_id is distinct from v_first;
  end if;
  return null;
end;
$$;
revoke all on function public.group_heads_sync() from public, anon, authenticated;

create trigger group_heads_sync
  after insert or delete on public.group_heads
  for each row execute function public.group_heads_sync();

-- An archived team has no heads (they may head a new team; 0062's unique index was partial too).
create function public.groups_archive_heads()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  delete from public.group_heads h where h.group_id = new.id;
  return null;
end;
$$;
revoke all on function public.groups_archive_heads() from public, anon, authenticated;

create trigger groups_archive_heads
  after update of archived_at on public.groups
  for each row when (old.archived_at is null and new.archived_at is not null)
  execute function public.groups_archive_heads();

-- The invariant, whoever writes people.group_id: a head of a box who no longer sits in the team's
-- parent group leaves the box (the others keep it), and the team is tidied as when any head goes
-- (an empty team with one head left is archived). A single head is left as today (their team moves
-- with them in the functions; an unlink leaves it as 0054 did).
--
-- Concurrency: the tree functions hold lock_people_tree; this trigger takes the same per-org lock
-- before it reads anything, then reads again (fresh snapshot), so it never acts on a head count
-- that a concurrent set_co_head / leave_co_head / box move has changed. Inside the functions the
-- lock is already held (re-entrant). A plain UPDATE (an unlink, an account deletion) holds the
-- person's row before the trigger can lock: should a tree function then wait for that same row,
-- Postgres detects the deadlock and aborts one side (nothing half-written; the caller retries).
-- Only rows of people who head a team lock at all.
create function public.people_leave_box_on_move()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_team uuid;
  v_parent uuid;
  v_now uuid;
begin
  if not exists (select 1 from public.group_heads h where h.person_id = new.id) then
    return null;
  end if;
  perform public.lock_people_tree(new.org_id);
  -- Again, under the lock.
  select h.group_id, t.parent_group_id into v_team, v_parent
  from public.group_heads h join public.groups t on t.id = h.group_id
  where h.person_id = new.id;
  if v_team is null then
    return null;
  end if;
  select p.group_id into v_now from public.people p where p.id = new.id;
  if v_parent is distinct from v_now and public.team_head_count(v_team) >= 2 then
    delete from public.group_heads h where h.person_id = new.id and h.group_id = v_team;
    perform public.tidy_team(v_team);
  end if;
  return null;
end;
$$;
revoke all on function public.people_leave_box_on_move() from public, anon, authenticated;

-- No column list: 0054's unlink trigger clears group_id in a BEFORE trigger, which an
-- "update of group_id" trigger would not see.
create trigger people_leave_box_on_move
  after update on public.people
  for each row when (old.group_id is distinct from new.group_id)
  execute function public.people_leave_box_on_move();

-- Every existing head is the one head of their team.
insert into public.group_heads (group_id, person_id, created_at)
select g.id, g.head_person_id, g.created_at
from public.groups g
join public.people p on p.id = g.head_person_id and p.org_id = g.org_id
where g.head_person_id is not null and g.archived_at is null
on conflict do nothing;

-- ---------------------------------------------------------------------------------------------
-- Helpers (internal: security definer callers only, under the lock)

-- The active team a person heads (alone or in a box), or null.
create function public.headed_team(p_person_id uuid)
returns uuid
language sql stable security definer set search_path = ''
as $$
  select coalesce(
    (select h.group_id from public.group_heads h join public.groups g on g.id = h.group_id and g.archived_at is null
     where h.person_id = p_person_id limit 1),
    (select g.id from public.groups g where g.head_person_id = p_person_id and g.archived_at is null limit 1)
  );
$$;
revoke all on function public.headed_team(uuid) from public, anon, authenticated;

-- How many heads a team has.
create function public.team_head_count(p_group_id uuid)
returns integer
language sql stable security definer set search_path = ''
as $$ select count(*)::integer from public.group_heads h where h.group_id = p_group_id $$;
revoke all on function public.team_head_count(uuid) from public, anon, authenticated;

-- 0062's person_team: a co-head's team is the box's (never a second one).
create or replace function public.person_team(p_person_id uuid)
returns uuid
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_person public.people;
  v_id uuid;
begin
  select * into v_person from public.people p where p.id = p_person_id;
  if v_person.group_id is null or not exists (
    select 1 from public.groups g where g.id = v_person.group_id and g.archived_at is null
  ) then
    return null;
  end if;
  v_id := public.headed_team(p_person_id);
  if v_id is null then
    insert into public.groups (org_id, name, parent_group_id, head_person_id)
    values (v_person.org_id, 'team ' || left(replace(p_person_id::text, '-', ''), 12), v_person.group_id, p_person_id)
    returning id into v_id;
  end if;
  insert into public.group_heads (group_id, person_id) values (v_id, p_person_id) on conflict do nothing;
  return v_id;
end;
$$;
revoke all on function public.person_team(uuid) from public, anon, authenticated;

-- 0062's tidy_team, plus: a box (two or more heads) is kept even with nobody in it.
create or replace function public.tidy_team(p_group_id uuid)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
begin
  if p_group_id is null then
    return;
  end if;
  update public.groups g set archived_at = now()
  where g.id = p_group_id and g.archived_at is null and g.head_person_id is not null
    and public.team_head_count(g.id) < 2
    and not exists (select 1 from public.people p where p.group_id = g.id)
    and not exists (select 1 from public.groups c where c.parent_group_id = g.id and c.archived_at is null)
    and not exists (select 1 from public.meetings mt where mt.group_id = g.id and mt.status in ('live', 'ending'));
end;
$$;
revoke all on function public.tidy_team(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- "Rapporterar till" (0062), for boxes: anyone in a box moves the whole box.

create or replace function public.set_manager(p_person_id uuid, p_mode text, p_manager_id uuid)
returns text
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_org uuid;
  v_person public.people;
  v_manager public.people;
  v_target uuid;
  v_old uuid;
  v_team uuid;
  v_heads uuid[];
  v_walk uuid;
  v_steps integer := 0;
begin
  select p.org_id into v_org from public.people p where p.id = p_person_id;
  if v_org is null or not public.org_has_tree(v_org) or not public.is_org_admin(v_org) then
    return 'forbidden';
  end if;
  perform public.lock_people_tree(v_org);
  -- Read everything again under the lock: a concurrent edit has committed by now.
  select * into v_person from public.people p where p.id = p_person_id;
  v_old := v_person.group_id;
  v_team := public.headed_team(p_person_id);
  if v_team is not null then
    select coalesce(array_agg(h.person_id), '{}') into v_heads from public.group_heads h where h.group_id = v_team;
  end if;

  if p_mode = 'manager' then
    select * into v_manager from public.people p where p.id = p_manager_id;
    if v_manager.id is null or v_manager.org_id <> v_org or v_manager.id = v_person.id then
      return 'invalid';
    end if;
    if v_manager.group_id is null or not exists (
      select 1 from public.groups g where g.id = v_manager.group_id and g.archived_at is null
    ) then
      return 'not_placed';
    end if;
    -- Never a cycle: not to a head of your own box, nor to anyone in your team or below it.
    if v_team is not null then
      if v_manager.id = any(v_heads) then
        return 'cycle';
      end if;
      v_walk := v_manager.group_id;
      while v_walk is not null and v_steps < 100 loop
        if v_walk = v_team then
          return 'cycle';
        end if;
        v_steps := v_steps + 1;
        select g.parent_group_id into v_walk from public.groups g where g.id = v_walk;
      end loop;
    end if;
    v_target := public.person_team(v_manager.id);
  elsif p_mode = 'top' then
    v_target := public.org_top_group(v_org);
  elsif p_mode = 'none' then
    if v_team is not null and coalesce(array_length(v_heads, 1), 0) >= 2 then
      -- One head of a box goes out of the tree: they leave the box, the others keep it.
      delete from public.group_heads h where h.person_id = p_person_id;
      update public.people set group_id = null where id = p_person_id;
      -- As when any head goes: one head left and nobody to lead is an empty team, tidied.
      perform public.tidy_team(v_team);
      perform public.tidy_team(v_old);
      return 'ok';
    end if;
    if v_team is not null and exists (select 1 from public.people p where p.group_id = v_team) then
      return 'has_reports';
    end if;
    v_target := null;
  else
    return 'invalid';
  end if;

  if v_target is not distinct from v_old then
    return 'ok';
  end if;
  if v_team is not null and v_target is not null and coalesce(array_length(v_heads, 1), 0) >= 2 then
    -- The box moves as one: the team first, then every head to where it now hangs.
    update public.groups set parent_group_id = v_target where id = v_team;
    -- Only heads that are still heads of this box and still where the box was (read under the lock).
    update public.people p set group_id = v_target
    where p.id = any(v_heads) and p.group_id is not distinct from v_old
      and exists (select 1 from public.group_heads h where h.person_id = p.id and h.group_id = v_team);
    perform public.tidy_team(v_old);
    return 'ok';
  end if;
  update public.people set group_id = v_target where id = p_person_id;
  -- Their team moves with them (it hangs under the group they sit in); out of the tree, their
  -- (empty) team is archived instead.
  if v_team is not null then
    if v_target is null then
      perform public.tidy_team(v_team);
    else
      update public.groups set parent_group_id = v_target where id = v_team;
    end if;
  end if;
  perform public.tidy_team(v_old);
  return 'ok';
end;
$$;
revoke all on function public.set_manager(uuid, text, uuid) from public, anon;
grant execute on function public.set_manager(uuid, text, uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- "Leder tillsammans med" and "Lämna"

-- B (p_person_id) leads together with A (p_with_id): B heads A's team (made when A has none yet)
-- and sits where A sits. Admins only. 'ok', or why not: 'forbidden', 'invalid', 'not_placed' (A is
-- not in the tree), 'cycle' (A is in B's team or below it), 'has_reports' (B leads a team of their
-- own with people in it: move them first).
create function public.set_co_head(p_person_id uuid, p_with_id uuid)
returns text
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_org uuid;
  v_b public.people;
  v_a public.people;
  v_b_team uuid;
  v_a_team uuid;
  v_walk uuid;
  v_steps integer := 0;
begin
  select p.org_id into v_org from public.people p where p.id = p_person_id;
  if v_org is null or not public.org_has_tree(v_org) or not public.is_org_admin(v_org) then
    return 'forbidden';
  end if;
  perform public.lock_people_tree(v_org);
  select * into v_b from public.people p where p.id = p_person_id;
  select * into v_a from public.people p where p.id = p_with_id;
  if v_a.id is null or v_a.org_id <> v_org or v_a.id = v_b.id then
    return 'invalid';
  end if;
  if v_a.group_id is null or not exists (
    select 1 from public.groups g where g.id = v_a.group_id and g.archived_at is null
  ) then
    return 'not_placed';
  end if;
  v_b_team := public.headed_team(v_b.id);
  v_a_team := public.headed_team(v_a.id);
  if v_b_team is not null and v_b_team = v_a_team then
    return 'ok';
  end if;
  if v_b_team is not null and public.team_head_count(v_b_team) < 2 then
    -- B leads alone: A must not sit in B's team or below it, and B's team must be empty.
    v_walk := v_a.group_id;
    while v_walk is not null and v_steps < 100 loop
      if v_walk = v_b_team then
        return 'cycle';
      end if;
      v_steps := v_steps + 1;
      select g.parent_group_id into v_walk from public.groups g where g.id = v_walk;
    end loop;
    -- (A live meeting keeps an empty team from being tidied away: refused as well.)
    if exists (select 1 from public.people p where p.group_id = v_b_team)
      or exists (select 1 from public.groups c where c.parent_group_id = v_b_team and c.archived_at is null)
      or exists (select 1 from public.meetings mt where mt.group_id = v_b_team and mt.status in ('live', 'ending')) then
      return 'has_reports';
    end if;
  end if;

  v_a_team := public.person_team(v_a.id);
  -- Out of any box (or empty team) B was in; then where A sits, as a head of A's team.
  delete from public.group_heads h where h.person_id = v_b.id;
  if v_b.group_id is distinct from v_a.group_id then
    update public.people set group_id = v_a.group_id where id = v_b.id;
  end if;
  insert into public.group_heads (group_id, person_id) values (v_a_team, v_b.id);
  if v_b_team is not null then
    perform public.tidy_team(v_b_team);
  end if;
  perform public.tidy_team(v_b.group_id);
  return 'ok';
end;
$$;
revoke all on function public.set_co_head(uuid, uuid) from public, anon;
grant execute on function public.set_co_head(uuid, uuid) to authenticated;

-- "Lämna": the person stops leading the box and stays where they sit. Admins only. 'ok', or
-- 'forbidden', 'invalid' (not in a box), 'last_head' (the only head: a single head stays as today).
create function public.leave_co_head(p_person_id uuid)
returns text
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_org uuid;
  v_team uuid;
begin
  select p.org_id into v_org from public.people p where p.id = p_person_id;
  if v_org is null or not public.org_has_tree(v_org) or not public.is_org_admin(v_org) then
    return 'forbidden';
  end if;
  perform public.lock_people_tree(v_org);
  v_team := public.headed_team(p_person_id);
  if v_team is null then
    return 'invalid';
  end if;
  if public.team_head_count(v_team) < 2 then
    return 'last_head';
  end if;
  delete from public.group_heads h where h.person_id = p_person_id and h.group_id = v_team;
  -- One head left and nobody to lead: an empty team, tidied as before.
  perform public.tidy_team(v_team);
  return 'ok';
end;
$$;
revoke all on function public.leave_co_head(uuid) from public, anon;
grant execute on function public.leave_co_head(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- The old group RPCs (0063): "this person's team" is any team they head; one head of a box is
-- never moved on their own ('co_head': set_person_group answers false, place_member null).

create or replace function public.people_tree_place(p_person_id uuid, p_group_id uuid)
returns text
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_person public.people;
  v_target public.groups;
  v_team uuid;
  v_walk uuid;
  v_steps integer := 0;
begin
  select * into v_person from public.people p where p.id = p_person_id;
  if v_person.id is null then
    return 'invalid';
  end if;
  if p_group_id is not null then
    select * into v_target from public.groups g where g.id = p_group_id and g.org_id = v_person.org_id and g.archived_at is null;
    if v_target.id is null then
      return 'invalid';
    end if;
  end if;
  if v_person.group_id is not distinct from p_group_id then
    return 'ok';
  end if;
  v_team := public.headed_team(p_person_id);
  if v_team is not null and public.team_head_count(v_team) >= 2 then
    return 'co_head';
  end if;

  if p_group_id is null then
    if v_team is not null and exists (select 1 from public.people p where p.group_id = v_team) then
      return 'has_reports';
    end if;
  else
    -- A team is joined only while its head is in the tree (where its team hangs).
    if v_target.head_person_id is not null and not exists (
      select 1 from public.people h join public.groups hg on hg.id = h.group_id and hg.archived_at is null
      where h.id = v_target.head_person_id
    ) then
      return 'not_placed';
    end if;
    -- Never a cycle: not into their own team or anywhere below it.
    if v_team is not null then
      v_walk := p_group_id;
      while v_walk is not null and v_steps < 100 loop
        if v_walk = v_team then
          return 'cycle';
        end if;
        v_steps := v_steps + 1;
        select g.parent_group_id into v_walk from public.groups g where g.id = v_walk;
      end loop;
    end if;
  end if;

  update public.people set group_id = p_group_id where id = p_person_id;
  -- Their team moves with them (0062); out of the tree, their (empty) team is archived.
  if v_team is not null then
    if p_group_id is null then
      perform public.tidy_team(v_team);
    else
      update public.groups set parent_group_id = p_group_id where id = v_team;
    end if;
  end if;
  perform public.tidy_team(v_person.group_id);
  return 'ok';
end;
$$;
revoke all on function public.people_tree_place(uuid, uuid) from public, anon, authenticated;

-- 0063's archive_group: "someone in the group leads an active team" now counts every head of a box.
create or replace function public.archive_group(p_id uuid)
returns boolean
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_org uuid;
begin
  select g.org_id into v_org from public.groups g where g.id = p_id and g.archived_at is null;
  if v_org is null or not public.is_org_admin(v_org) then
    return false;
  end if;
  perform public.lock_people_tree(v_org);
  if not exists (select 1 from public.groups g where g.id = p_id and g.archived_at is null) then
    return false;
  end if;
  if exists (select 1 from public.groups c where c.parent_group_id = p_id and c.archived_at is null)
    or exists (select 1 from public.meetings mt where mt.group_id = p_id and mt.status in ('live', 'ending')) then
    return false;
  end if;
  if exists (
    select 1 from public.people p
    where p.group_id = p_id and public.headed_team(p.id) is not null
  ) then
    return false;
  end if;
  if exists (select 1 from public.orgs o where o.id = v_org and o.kind = 'forening' and o.groups_enabled)
    and not exists (select 1 from public.groups g where g.org_id = v_org and g.archived_at is null and g.id <> p_id) then
    return false;
  end if;
  update public.people p set group_id = null where p.group_id = p_id;
  update public.groups g set archived_at = now() where g.id = p_id;
  return true;
end;
$$;
revoke all on function public.archive_group(uuid) from public, anon;
grant execute on function public.archive_group(uuid) to authenticated;
