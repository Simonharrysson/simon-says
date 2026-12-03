-- Templates by upload (spec 2026-12-02 "The protocol lives in Simon Says" §3, PR B).
--
-- A template is one uploaded protocol, kept, plus the format learned from it once (a
-- format_profiles row, kind 'learned'). Each meeting reuses that format; its variable parts (date,
-- time, attendees, agenda items, the notes) are filled per meeting, the rest stays as the org wrote it.
--
-- * format_templates: an org's templates (several per org), each pointing at its format_profiles
--   row. Every member reads the list (names, which format); admins only create, rename and delete,
--   and only through the functions below (no write grants). Delete is soft: past meetings keep
--   their format row, the stored file is removed by the server.
-- * a private storage bucket `format-templates`: one file per template at
--   `<org id>/<template id>.<pdf|docx|txt|md>` (both ids, never a file name), at most 5 MB.
--   Only the server writes and deletes them (service role, after the route's admin check); only
--   the org's admins can read them; members never see the file. Nothing is served from the bucket
--   but a 60-second signed URL the server makes for an admin.
-- * backfill: each distinct learned format of an org becomes one template (its newest row, the
--   default one when it is the default), so nothing is lost and no two entries look the same.
--
-- Additive and backward compatible: a new table, a new bucket, new functions, one new unique
-- index on format_profiles (id is already unique). Old code never reads any of it.

-- ---------------------------------------------------------------------------------------------
-- format_templates

-- The composite key the template's foreign key needs: a template's format is its own org's.
create unique index format_profiles_id_org_idx on public.format_profiles (id, org_id);

create table public.format_templates (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs on delete cascade,
  format_profile_id uuid not null,
  name text not null check (
    length(btrim(name)) between 1 and 60
    -- The built-ins' names (sv and en): a template never looks like one of them.
    and lower(btrim(name)) not in ('standard', 'tom', 'blank')
  ),
  -- The kept file: its kind and size. Null for a template without a file (a backfilled learned
  -- format, or a deleted template whose file was removed).
  file_kind text check (file_kind in ('pdf', 'docx', 'txt', 'md')),
  file_size integer check (file_size is null or file_size between 1 and 5242880),
  created_by uuid references auth.users on delete set null,
  created_at timestamptz not null default now(),
  deleted_at timestamptz,
  foreign key (format_profile_id, org_id) references public.format_profiles (id, org_id) on delete cascade
);
create unique index format_templates_profile_idx on public.format_templates (format_profile_id);
-- No two live templates of an org share a name (case and outer spaces ignored).
create unique index format_templates_name_idx on public.format_templates (org_id, lower(btrim(name))) where deleted_at is null;
create index format_templates_org_idx on public.format_templates (org_id, created_at desc);

alter table public.format_templates enable row level security;
revoke all on table public.format_templates from anon, authenticated, service_role;
grant select on table public.format_templates to authenticated;
grant select, insert, update, delete on table public.format_templates to service_role;
create policy format_templates_select on public.format_templates for select to authenticated
  using (public.is_org_member(org_id));

-- A free name for a new template in this org: the name tidied (spaces collapsed, at most 56
-- characters), "Mall" when empty, then " 2", " 3"… until no live template and no built-in has it.
create function public.free_template_name(p_org_id uuid, p_name text)
returns text
language plpgsql stable set search_path = ''
as $$
declare
  -- Trimmed again after the cut: a name cut at a space must not end in one (the unique index and
  -- the check compare btrim(name), so "Mall " and "Mall" would collide as 23505).
  v_base text := btrim(left(btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g')), 56));
  v_name text;
  v_n int := 1;
begin
  if v_base = '' then v_base := 'Mall'; end if;
  loop
    v_name := case when v_n = 1 then v_base else v_base || ' ' || v_n end;
    exit when lower(v_name) not in ('standard', 'tom', 'blank')
      and not exists (
        select 1 from public.format_templates t
        where t.org_id = p_org_id and t.deleted_at is null and lower(btrim(t.name)) = lower(v_name)
      );
    v_n := v_n + 1;
  end loop;
  return v_name;
end;
$$;
revoke all on function public.free_template_name(uuid, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Storage: the kept files

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'format-templates',
  'format-templates',
  false,
  5242880,
  array['application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'text/plain', 'text/markdown']
)
on conflict (id) do update
  set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- The org a template file belongs to: `<uuid>/<uuid>.(pdf|docx|txt|md)` only; anything else is
-- null (a bad name is refused by every policy, never a cast error). No "..", no sub-folders.
create function public.format_template_org(p_name text)
returns uuid
language sql immutable set search_path = ''
as $$
  select case
    when p_name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(pdf|docx|txt|md)$'
    then split_part(p_name, '/', 1)::uuid
  end;
$$;
revoke all on function public.format_template_org(text) from public, anon;
grant execute on function public.format_template_org(text) to authenticated, service_role;

-- Reading: the org's admins only (members never see an org's uploaded protocol); the server makes
-- their 60-second signed link as them, so this policy is checked again. Writing, replacing and
-- deleting: no policy at all. Only the server (service role) does that, after the route's admin
-- check: it signs the one upload URL for a fresh key and removes files.
create policy format_templates_files_select on storage.objects for select to authenticated
  using (bucket_id = 'format-templates' and public.is_org_admin(public.format_template_org(name)));

-- Files no live template keeps (an upload the page never finished, a failed learn, a deleted
-- template whose removal failed): the daily cron removes them once they are two hours old.
-- Service role only; names only, never the content.
create function public.stale_template_files()
returns setof text
language sql stable security definer set search_path = ''
as $$
  select o.name from storage.objects o
  where o.bucket_id = 'format-templates'
    and o.created_at < now() - interval '2 hours'
    and not exists (
      select 1 from public.format_templates t
      where t.deleted_at is null and t.file_kind is not null
        and o.name = t.org_id::text || '/' || t.id::text || '.' || t.file_kind
    )
  order by o.created_at
  limit 500;
$$;
revoke all on function public.stale_template_files() from public, anon, authenticated;
grant execute on function public.stale_template_files() to service_role;

-- ---------------------------------------------------------------------------------------------
-- Admin functions (as the signed-in admin; every one checks is_org_admin)

-- Drafts: what the learn step proposed for one uploaded file, kept by the SERVER until the admin
-- saves it (or not). The profile and the file's sniffed kind and size are stored here by the server
-- (service role) after it read the file itself; "Spara mall" sends only the draft's id and a name,
-- never a profile or file facts. A draft lives one hour (the cron removes older ones; the file goes
-- with the 2-hour sweep above). Nobody signed in reads or writes this table.
create table public.template_drafts (
  id uuid primary key,
  org_id uuid not null references public.orgs on delete cascade,
  profile jsonb not null check (jsonb_typeof(profile) = 'object' and profile->>'kind' = 'learned'),
  file_kind text not null check (file_kind in ('pdf', 'docx', 'txt', 'md')),
  file_size integer not null check (file_size between 1 and 5242880),
  created_by uuid references auth.users on delete set null,
  created_at timestamptz not null default now()
);
create index template_drafts_created_idx on public.template_drafts (created_at);
alter table public.template_drafts enable row level security;
revoke all on table public.template_drafts from anon, authenticated, service_role;
grant select, insert, update, delete on table public.template_drafts to service_role;

-- Drafts older than an hour: the cron's sweep (service role). Returns how many went.
create function public.delete_expired_template_drafts()
returns integer
language sql volatile security definer set search_path = ''
as $$
  with gone as (delete from public.template_drafts d where d.created_at < now() - interval '1 hour' returning 1)
  select count(*)::int from gone;
$$;
revoke all on function public.delete_expired_template_drafts() from public, anon, authenticated;
grant execute on function public.delete_expired_template_drafts() to service_role;

-- "Spara mall": an admin of the org saves a draft (at most an hour old) as a template, under a free
-- name (theirs, else the format's title). Everything else comes from the draft: the learned format
-- (a new, non-default format_profiles row) and the file's kind and size; the file must still be in
-- the bucket under `<org>/<draft id>.<kind>`. The 20-template cap is checked under the org's row
-- lock in this same transaction, so two saves can never both pass it. The draft is consumed.
-- Returns the format_profiles id; the template's id is the draft's.
create function public.save_template_draft(p_org_id uuid, p_draft_id uuid, p_name text)
returns uuid
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_draft public.template_drafts;
  v_profile_id uuid;
begin
  if not public.is_org_admin(p_org_id) then
    raise exception 'only org admins can add templates' using errcode = '42501';
  end if;
  -- One at a time per org: the cap and the free name hold under concurrent saves.
  perform 1 from public.orgs o where o.id = p_org_id for update;
  select * into v_draft from public.template_drafts d
  where d.id = p_draft_id and d.org_id = p_org_id and d.created_at > now() - interval '1 hour'
  for update;
  if not found then
    raise exception 'draft not found' using errcode = 'P0002';
  end if;
  perform 1 from storage.objects o
  where o.bucket_id = 'format-templates' and o.name = p_org_id::text || '/' || v_draft.id::text || '.' || v_draft.file_kind;
  if not found then
    raise exception 'template file not found' using errcode = 'P0002';
  end if;
  if (select count(*) from public.format_templates t where t.org_id = p_org_id and t.deleted_at is null) >= 20 then
    raise exception 'too many templates' using errcode = 'P0001';
  end if;
  insert into public.format_profiles (org_id, kind, profile, approved_by, approved_at, is_default)
  values (p_org_id, 'learned', v_draft.profile, auth.uid(), now(), false)
  returning id into v_profile_id;
  insert into public.format_templates (id, org_id, format_profile_id, name, file_kind, file_size, created_by)
  values (
    v_draft.id, p_org_id, v_profile_id,
    public.free_template_name(p_org_id, coalesce(nullif(btrim(coalesce(p_name, '')), ''), v_draft.profile->>'title')),
    v_draft.file_kind, v_draft.file_size, auth.uid()
  );
  delete from public.template_drafts where id = v_draft.id;
  return v_profile_id;
end;
$$;

-- Rename a live template. A name another live template has: 23505; a built-in's or a blank one: 23514.
create function public.rename_format_template(p_org_id uuid, p_template_id uuid, p_name text)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
begin
  if not public.is_org_admin(p_org_id) then
    raise exception 'only org admins can rename templates' using errcode = '42501';
  end if;
  update public.format_templates t
  set name = btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'))
  where t.id = p_template_id and t.org_id = p_org_id and t.deleted_at is null;
  if not found then
    raise exception 'template not found' using errcode = 'P0002';
  end if;
end;
$$;

-- Delete a template (soft): it leaves every list and can no longer be started with; past meetings
-- keep their format row. When its format is the org's default, the org falls back to Standard.
-- Returns the kept file's object name (the server removes it), or null when it had none.
create function public.delete_format_template(p_org_id uuid, p_template_id uuid)
returns text
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_row public.format_templates;
begin
  if not public.is_org_admin(p_org_id) then
    raise exception 'only org admins can delete templates' using errcode = '42501';
  end if;
  select * into v_row from public.format_templates t
  where t.id = p_template_id and t.org_id = p_org_id and t.deleted_at is null
  for update;
  if not found then
    raise exception 'template not found' using errcode = 'P0002';
  end if;
  update public.format_templates set deleted_at = now(), file_kind = null, file_size = null where id = v_row.id;
  update public.format_profiles set is_default = false where id = v_row.format_profile_id and is_default;
  return case when v_row.file_kind is null then null else p_org_id::text || '/' || v_row.id::text || '.' || v_row.file_kind end;
end;
$$;

-- A learned format approved in Mötesformat (POST /formats, kind 'learned') joins the templates:
-- the live template with the same format moves to this newest row (no second, same-looking
-- entry); otherwise a new template, named after the format (or "Ert format"). Returns its id.
create function public.ensure_format_template(p_org_id uuid, p_profile_id uuid)
returns uuid
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_profile jsonb;
  v_id uuid;
begin
  if not public.is_org_admin(p_org_id) then
    raise exception 'only org admins can add templates' using errcode = '42501';
  end if;
  select f.profile into v_profile from public.format_profiles f
  where f.id = p_profile_id and f.org_id = p_org_id and f.kind = 'learned';
  if not found then
    raise exception 'format profile not found in this org' using errcode = '42501';
  end if;
  perform 1 from public.orgs o where o.id = p_org_id for update;
  select t.id into v_id from public.format_templates t where t.format_profile_id = p_profile_id;
  if found then return v_id; end if;
  select t.id into v_id from public.format_templates t
  join public.format_profiles f on f.id = t.format_profile_id
  where t.org_id = p_org_id and t.deleted_at is null and f.profile = v_profile
  order by t.created_at desc
  limit 1;
  if found then
    update public.format_templates set format_profile_id = p_profile_id where id = v_id;
    return v_id;
  end if;
  -- The same cap as save_template_draft (the backfill below is exempt: it only keeps what exists).
  if (select count(*) from public.format_templates t where t.org_id = p_org_id and t.deleted_at is null) >= 20 then
    raise exception 'too many templates' using errcode = 'P0001';
  end if;
  insert into public.format_templates (org_id, format_profile_id, name, created_by)
  values (p_org_id, p_profile_id, public.free_template_name(p_org_id, coalesce(nullif(btrim(v_profile->>'name'), ''), 'Ert format')), auth.uid())
  returning id into v_id;
  return v_id;
end;
$$;

revoke all on function public.save_template_draft(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.rename_format_template(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.delete_format_template(uuid, uuid) from public, anon, authenticated;
revoke all on function public.ensure_format_template(uuid, uuid) from public, anon, authenticated;
grant execute on function public.save_template_draft(uuid, uuid, text) to authenticated;
grant execute on function public.rename_format_template(uuid, uuid, text) to authenticated;
grant execute on function public.delete_format_template(uuid, uuid) to authenticated;
grant execute on function public.ensure_format_template(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- The learn step's own limit: at most 20 paid learns per org and hour. Claimed atomically (one
-- claim at a time per org), so concurrent uploads can't all pay. Rows are the claims; nobody reads
-- them directly (RLS on, no policies).

create table public.template_learn_claims (
  id bigint generated always as identity primary key,
  org_id uuid not null references public.orgs on delete cascade,
  claimed_at timestamptz not null default now()
);
create index template_learn_claims_recent on public.template_learn_claims (org_id, claimed_at);
alter table public.template_learn_claims enable row level security;
revoke all on table public.template_learn_claims from anon, authenticated;

create function public.claim_template_learn(p_org_id uuid)
returns boolean
language plpgsql volatile security definer set search_path = ''
as $$
begin
  if not public.is_org_admin(p_org_id) then
    raise exception 'only org admins can add templates' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtext('template_learn:' || p_org_id::text));
  if (select count(*) from public.template_learn_claims c
      where c.org_id = p_org_id and c.claimed_at > now() - interval '1 hour') >= 20 then
    return false;
  end if;
  insert into public.template_learn_claims (org_id) values (p_org_id);
  delete from public.template_learn_claims c where c.org_id = p_org_id and c.claimed_at < now() - interval '1 day';
  return true;
end;
$$;
revoke all on function public.claim_template_learn(uuid) from public, anon;
grant execute on function public.claim_template_learn(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- The Må-runda (check-in round) is removed everywhere (Simon, 2026-12): saved formats drop their
-- check-in item (role or key "checkin", or a label such as "Må-runda"), so neither the backfilled
-- templates nor anything else previews one. The app drops the same items on read
-- (lib/formats/schema.ts isCheckinItem), so this only makes the stored rows say what is shown.

update public.format_profiles f
set profile = jsonb_set(
  f.profile,
  '{fixedAgendaItems}',
  coalesce(
    (select jsonb_agg(i order by n)
     from jsonb_array_elements(f.profile->'fixedAgendaItems') with ordinality as e(i, n)
     where not (
       i->>'role' = 'checkin' or i->>'key' = 'checkin'
       or coalesce(i->>'label', '') ~* '^\s*(\d+[.)]\s*|§\s*\d+\s*)?(må[\s-]?runda|måenderunda|mående|incheckning(srunda)?|check[\s-]?in([\s-]?runda)?|hur mår (vi|ni|alla))\M'
     )),
    '[]'::jsonb
  )
)
where jsonb_typeof(f.profile->'fixedAgendaItems') = 'array'
  and exists (
    select 1 from jsonb_array_elements(f.profile->'fixedAgendaItems') i
    where i->>'role' = 'checkin' or i->>'key' = 'checkin'
      or coalesce(i->>'label', '') ~* '^\s*(\d+[.)]\s*|§\s*\d+\s*)?(må[\s-]?runda|måenderunda|mående|incheckning(srunda)?|check[\s-]?in([\s-]?runda)?|hur mår (vi|ni|alla))\M'
  );

-- ---------------------------------------------------------------------------------------------
-- Backfill: every org's distinct learned formats become templates (oldest first, so the first
-- keeps the plain name). Per distinct profile the default row when it is one, else the newest.
-- Every format_profiles row stays as it is.

do $$
declare
  r record;
begin
  for r in
    select x.id, x.org_id, x.profile, x.created_at
    from (
      select f.id, f.org_id, f.profile, f.created_at,
        row_number() over (partition by f.org_id, f.profile order by f.is_default desc, f.created_at desc) as rn
      from public.format_profiles f
      where f.kind = 'learned'
    ) x
    where x.rn = 1
    order by x.org_id, x.created_at
  loop
    insert into public.format_templates (org_id, format_profile_id, name, created_at)
    values (r.org_id, r.id, public.free_template_name(r.org_id, coalesce(nullif(btrim(r.profile->>'name'), ''), 'Ert format')), r.created_at);
  end loop;
end;
$$;
