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
-- Strictly additive: two nullable columns, three new functions, the two select policies widened
-- to the new rule (null rows read exactly as under 0074).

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
