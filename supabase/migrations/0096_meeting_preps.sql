-- "Förbered möte", in the app (Simon's decision after PR D #123, which removed the Google-Doc version).
-- The next meeting's agenda is prepared inside Simon Says and saved per upcoming meeting: a
-- calendar event (`event:<id>`) or a date (`date:YYYY-MM-DD`). "Starta mötet" preselects it and
-- the meeting's in-app document starts from its items. Nothing is written to Google.
--
-- Strictly additive: one new table, three new functions, no change to any existing object.
-- prepared_agendas (0033, the Doc version) stays as it is, read by nothing new.
--
-- Who:
-- * writes (insert, update, delete): whoever may start a meeting in the org (a member of an org
--   that is not a Privat space, the start's own rule), and only rows they can also see;
-- * reads: members who can see the meeting it is for, by the meetings rule (foretag_can_see_parts
--   with the preparer as the "starter"): a group's or a Privat möte's agenda follows the tree.
-- The server (service role) claims a prep when a meeting starts from it: `used_at` (set once, never
-- cleared) and `used_meeting_id` (the meeting; set null if that meeting is deleted, the prep stays
-- used). A used prep is no longer edited, and its slot is free again (a second meeting that day).
-- Readers see `used_at`, never `used_meeting_id` (a meeting they may not see).
-- The day, the time of a calendar event's prep and the title are the server's: a person writes the
-- items (and a date's time); the day of a date's prep comes from its slot (the trigger).
-- `group_id` and `private` are the server's for now (no insert grant): the editor prepares the
-- whole org's agenda; the columns and the rule are here so a group's or a Privat möte's agenda
-- follows the meetings rule the day the editor offers them.
--
-- items: the agenda, in order: [{ id, label, role, note?, goalId? }] (the app normalises it;
-- bounded here). Never the carried tasks themselves: "Från förra veckan" is read when the meeting
-- starts (and shown live in the editor), so the row never holds a task someone else can't see.

create table public.meeting_preps (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs on delete cascade,
  -- `event:<calendar event id>` or `date:YYYY-MM-DD`: which upcoming meeting this is.
  -- (Postgres caps a regex repetition at 255: the event id's length is bounded apart.)
  slot text not null check (char_length(slot) <= 1030 and slot ~ '^(event:[A-Za-z0-9_-]+|date:[0-9]{4}-[0-9]{2}-[0-9]{2})$'),
  meeting_date date not null,
  meeting_time text check (meeting_time is null or meeting_time ~ '^[0-2][0-9]:[0-5][0-9]$'),
  -- The calendar event's title, when prepared from one (the förening's text: shown, never logged).
  title text check (title is null or char_length(title) between 1 and 300),
  group_id uuid references public.groups (id) on delete set null,
  private boolean not null default false,
  items jsonb not null default '[]'::jsonb
    check (jsonb_typeof(items) = 'array' and jsonb_array_length(items) <= 40 and octet_length(items::text) <= 100000),
  prepared_by uuid default auth.uid() references auth.users on delete set null,
  updated_by uuid references auth.users on delete set null,
  used_meeting_id uuid references public.meetings on delete set null,
  used_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- One open agenda per meeting (and group); a Privat möte's agenda is its preparer's own (its id
-- once the preparer's account is gone), so two people never collide on a row one of them can't
-- see. A used prep leaves the slot.
create unique index meeting_preps_slot_idx on public.meeting_preps (
  org_id,
  slot,
  coalesce(group_id, '00000000-0000-0000-0000-000000000000'::uuid),
  (case when private then coalesce(prepared_by, id) end)
) nulls not distinct
where used_at is null;
create index meeting_preps_org_date_idx on public.meeting_preps (org_id, meeting_date);

-- May the caller start a meeting in this org (lib/meetings/start.ts: a member; never a Privat space)?
create function public.can_prepare_meeting(p_org uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.org_members m
    join public.orgs o on o.id = m.org_id
    where m.org_id = p_org and m.user_id = auth.uid() and o.kind <> 'privat'
  );
$$;
revoke all on function public.can_prepare_meeting(uuid) from public, anon;
grant execute on function public.can_prepare_meeting(uuid) to authenticated, service_role;

-- May the caller see a prepared agenda: the meetings rule (0050/0054/0072) with the preparer as
-- the one who started it. A member of an org without groups sees every agenda but a Privat möte's.
create function public.can_see_meeting_prep(p_org uuid, p_group uuid, p_private boolean, p_prepared_by uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$ select auth.uid() is not null and public.foretag_can_see_parts(auth.uid(), p_org, p_group, p_private, p_prepared_by, false) $$;
revoke all on function public.can_see_meeting_prep(uuid, uuid, boolean, uuid) from public, anon;
grant execute on function public.can_see_meeting_prep(uuid, uuid, boolean, uuid) to authenticated, service_role;

-- updated_at / updated_by on every change; the preparer, the org and the slot never change; once
-- used, always used. A date's prep is on its slot's day. A person (not the server) never sets a
-- calendar event's day, time or title: they start as today / none and the server writes them from
-- the calendar (app/api/orgs/<id>/forbered); the column grants below keep them out of updates.
create function public.meeting_preps_touch()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  new.updated_at := now();
  if auth.uid() is not null then
    new.updated_by := auth.uid();
  end if;
  if tg_op = 'UPDATE' then
    new.prepared_by := old.prepared_by;
    new.org_id := old.org_id;
    new.slot := old.slot;
    new.used_at := coalesce(old.used_at, new.used_at);
    if auth.uid() is not null and new.slot like 'event:%' then
      new.meeting_time := old.meeting_time;
    end if;
  elsif auth.uid() is not null and new.slot like 'event:%' then
    new.meeting_date := (now() at time zone 'Europe/Stockholm')::date;
    new.meeting_time := null;
    new.title := null;
  end if;
  if new.slot like 'date:%' then
    new.meeting_date := substr(new.slot, 6)::date;
  end if;
  return new;
end;
$$;
revoke all on function public.meeting_preps_touch() from public, anon, authenticated;
create trigger meeting_preps_touch before insert or update on public.meeting_preps
  for each row execute function public.meeting_preps_touch();

alter table public.meeting_preps enable row level security;
revoke all on table public.meeting_preps from anon, authenticated, service_role;
grant select, insert, update, delete on table public.meeting_preps to service_role;
grant delete on table public.meeting_preps to authenticated;
-- Every column but the meeting that used it (a reader may not see that meeting): used_at says enough.
grant select (id, org_id, slot, meeting_date, meeting_time, title, group_id, private, items, prepared_by, updated_by, used_at, created_at, updated_at)
  on table public.meeting_preps to authenticated;
-- Columns a person writes: the items, and a date's time. The rest is the server's (or the trigger's).
grant insert (org_id, slot, meeting_time, items) on table public.meeting_preps to authenticated;
grant update (meeting_time, items) on table public.meeting_preps to authenticated;

create policy meeting_preps_select on public.meeting_preps for select to authenticated
  using (public.can_see_meeting_prep(org_id, group_id, private, prepared_by));
create policy meeting_preps_insert on public.meeting_preps for insert to authenticated
  with check (
    prepared_by = auth.uid()
    and used_at is null
    and public.can_prepare_meeting(org_id)
    and public.can_see_meeting_prep(org_id, group_id, private, prepared_by)
  );
create policy meeting_preps_update on public.meeting_preps for update to authenticated
  using (
    used_at is null
    and public.can_prepare_meeting(org_id)
    and public.can_see_meeting_prep(org_id, group_id, private, prepared_by)
  )
  with check (
    used_at is null
    and public.can_prepare_meeting(org_id)
    and public.can_see_meeting_prep(org_id, group_id, private, prepared_by)
  );
create policy meeting_preps_delete on public.meeting_preps for delete to authenticated
  using (
    used_at is null
    and public.can_prepare_meeting(org_id)
    and public.can_see_meeting_prep(org_id, group_id, private, prepared_by)
  );
