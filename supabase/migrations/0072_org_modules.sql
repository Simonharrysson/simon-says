-- 0072: Organisationer. Föreningar and Företag become one concept; orgs.kind ('forening' |
-- 'foretag' | 'annat' (new) | 'privat') only picks the wording and the default modules
-- (lib/orgs/modules.ts presetFor). Admins switch modules per org. Additive and backward compatible
-- with deployed v1: nothing a deployed query reads changes shape, and every existing org answers as
-- before on every table.
--
-- Modules and where they live (one source of truth each, no parallel flags):
-- * tree (Vem ser vad): orgs.groups_enabled (0054). Default on for 'foretag' and 'annat' (a trigger
--   on insert: deployed v1's create_foretag doesn't set it), off for 'forening'. Existing companies
--   are backfilled to on, so org_has_tree() answers exactly as before for every row; it now reads
--   the flag only, and set_org_groups() takes any org but a Privat space.
-- * customers (Kunder): orgs.customers_enabled (new), default off for every kind (presetFor).
--   Existing companies are backfilled to on, so deployed v1 and their Kunder keep working.
-- * stadgar: orgs.stadgar_enabled (new), default on; only a förening uses it (the app).
-- * guestInvites: orgs.invite_attendees (0067). 0067's SQL is NOT touched: guests stay impossible
--   for anything but a förening (no 'foretag' until a DPA exists; 'annat' is not a way around it).
-- * statusPage: orgs.show_on_status (0002), a förening only (lib/status.ts re-checks the kind).
--
-- One visibility rule for every kind (0054's, now also for a company):
-- * tree ON (groups_enabled): the tree's rule (0050).
-- * tree OFF: every member sees every NON-PRIVATE meeting of the org, a group's included. A Privat
--   möte stays starter + attendees + admins. The app asks to confirm before turning it off.
-- Held tasks, Doc-share revocations and the reconcile queue follow visibility itself in every org
-- but a Privat space (a Privat möte narrows visibility with the tree off too).
--
-- Customers in an org other than a Företag: contexts (0045) get the Företag's rules (0050) in every
-- org but a Privat space (admins, or members who see a meeting with the customer). Föreningar had no
-- contexts, so no row changes visibility.
--
-- Creation: 'annat' is made through create_annat() (any signed-in user, under the förening limits,
-- 0063, which now count 'forening' and 'annat' together; a Företag stays allow-listed, 0050/0063).
-- orgs.kind still has no client grant.

-- ---------------------------------------------------------------------------------------------
-- Kinds

alter table public.orgs drop constraint if exists orgs_kind_check;
alter table public.orgs add constraint orgs_kind_check check (kind in ('forening', 'privat', 'foretag', 'annat'));

-- ---------------------------------------------------------------------------------------------
-- The new module flags. No client grant: only set_org_modules() writes them; clients read them.

alter table public.orgs add column customers_enabled boolean not null default false;
alter table public.orgs add column stadgar_enabled boolean not null default true;

-- The tree's default per kind (presetFor): on for a company and for "annat".
create function public.orgs_module_defaults()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.kind in ('foretag', 'annat') then
    new.groups_enabled := true;
  end if;
  return new;
end;
$$;
revoke all on function public.orgs_module_defaults() from public, anon, authenticated;

create trigger orgs_module_defaults
  before insert on public.orgs
  for each row execute function public.orgs_module_defaults();

-- Existing companies: the tree they always had (0050) and their customers (0050), now as flags.
-- Nothing else is written: every förening keeps its own groups_enabled.
update public.orgs set groups_enabled = true where kind = 'foretag' and not groups_enabled;
update public.orgs set customers_enabled = true where kind = 'foretag' and not customers_enabled;

-- Customers / stadgar, admins only. Null leaves a module as it is. False when refused.
create function public.set_org_modules(p_org_id uuid, p_customers boolean, p_stadgar boolean)
returns boolean
language plpgsql volatile security definer set search_path = ''
as $$
begin
  if not public.is_org_admin(p_org_id) then
    return false;
  end if;
  update public.orgs o
  set customers_enabled = coalesce(p_customers, o.customers_enabled),
      stadgar_enabled = coalesce(p_stadgar, o.stadgar_enabled)
  where o.id = p_org_id and o.kind <> 'privat';
  return found;
end;
$$;
revoke all on function public.set_org_modules(uuid, boolean, boolean) from public, anon;
grant execute on function public.set_org_modules(uuid, boolean, boolean) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- The tree: the flag only (every company has it on after the backfill above).

create or replace function public.org_has_tree(p_org_id uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$ select exists (select 1 from public.orgs o where o.id = p_org_id and o.groups_enabled) $$;

-- The visibility predicate (0050, 0054). The one-join fast path: no tree and not private (any kind).
create or replace function public.foretag_can_see_parts(
  p_user uuid,
  p_org uuid,
  p_group uuid,
  p_private boolean,
  p_started_by uuid,
  p_attended boolean
)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce((
    select (not o.groups_enabled and not coalesce(p_private, false))
      or public.foretag_rule(p_user, p_org, p_group, p_private, p_started_by, p_attended, m.role = 'admin')
    from public.org_members m
    join public.orgs o on o.id = m.org_id
    where m.org_id = p_org and m.user_id = p_user
  ), false);
$$;

create or replace function public.foretag_can_see(p_user uuid, p_meeting_id uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1
    from public.meetings mt
    join public.org_members m on m.org_id = mt.org_id and m.user_id = p_user
    join public.orgs o on o.id = mt.org_id
    where mt.id = p_meeting_id
      and (
        (not o.groups_enabled and not mt.private)
        or public.foretag_rule(
          p_user, mt.org_id, mt.group_id, mt.private, mt.started_by,
          exists (select 1 from public.meeting_attendees a where a.meeting_id = mt.id and a.user_id = p_user),
          m.role = 'admin'
        )
      )
  );
$$;

-- Held tasks (0050/0054): any org but a Privat space. "Can't see" is the rule above, so with the
-- tree off only a Privat möte's tasks for someone outside it are held.
create or replace function public.create_task_handoffs(p_meeting_id uuid, p_owners jsonb)
returns int
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_n int;
begin
  delete from public.task_handoffs h
  using public.people p
  where h.meeting_id = p_meeting_id and h.status = 'pending' and p.id = h.owner_person_id
    and p.member_user_id is not null and public.foretag_can_see(p.member_user_id, p_meeting_id);

  insert into public.task_handoffs (org_id, meeting_id, item_id, owner_person_id, text, due, due_date, from_user_id, from_name)
  select mt.org_id, mt.id, n.id, p.id,
    left(btrim(coalesce(nullif(btrim(w.text), ''), n.text)), 500), left(n.due, 100), n.due_date, mt.started_by,
    (select s.name from public.people s where s.org_id = mt.org_id and s.member_user_id = mt.started_by limit 1)
  from public.meetings mt
  join public.orgs o on o.id = mt.org_id and o.kind <> 'privat'
  join jsonb_to_recordset(coalesce(p_owners, '[]'::jsonb)) as w(item_id text, person_id uuid, text text) on true
  join public.note_items n on n.meeting_id = mt.id and n.id = w.item_id
  join public.people p on p.id = w.person_id and p.org_id = mt.org_id and p.member_user_id is not null
  where mt.id = p_meeting_id and mt.status = 'done'
    and n.section = 'action' and not n.deleted_by_human and not coalesce(n.done, false)
    and length(btrim(coalesce(nullif(btrim(w.text), ''), n.text))) between 1 and 500
    and not public.foretag_can_see(p.member_user_id, mt.id)
  on conflict (meeting_id, item_id) do nothing;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

-- Reconcile queues (0053, 0054): any org but a Privat space (a role change can take a Privat möte away).
create or replace function public.queue_foretag_reconcile(p_org uuid)
returns void
language sql volatile security definer set search_path = ''
as $$
  insert into public.foretag_reconcile_queue (org_id)
  select o.id from public.orgs o where o.id = p_org and o.kind <> 'privat'
  on conflict (org_id) do update set queued_at = now(), leased_until = null;
$$;

create or replace function public.users_email_queue_reconcile()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.email is distinct from old.email then
    begin
      insert into public.foretag_reconcile_queue (org_id)
      select o.id from public.org_members m join public.orgs o on o.id = m.org_id and o.kind <> 'privat'
      where m.user_id = new.id
      on conflict (org_id) do update set queued_at = now(), leased_until = null;
    exception when others then
      raise warning 'users_email_queue_reconcile: % (%)', sqlerrm, sqlstate;
    end;
  end if;
  return new;
end;
$$;

-- An account deletion's Doc shares (0070's body): revoked through the starter in any org but Privat.
create or replace function public.doc_share_queue_revocation()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  begin
    if old.permission_id is not null and not exists (select 1 from auth.users u where u.id = old.user_id) then
      insert into public.doc_share_revocations (doc_id, owner_user_id, permission_id)
      select mt.doc_id, mt.started_by, old.permission_id
      from public.meetings mt
      join public.orgs o on o.id = mt.org_id and o.kind <> 'privat'
      where mt.id = old.meeting_id and mt.doc_id is not null and mt.drive_account_sub is null
        and mt.started_by is not null and mt.started_by <> old.user_id;
      insert into public.doc_share_revocations (doc_id, owner_user_id, permission_id, org_id, drive_account_sub)
      select mt.doc_id, null, old.permission_id, mt.org_id, mt.drive_account_sub
      from public.meetings mt
      where mt.id = old.meeting_id and mt.doc_id is not null and mt.drive_account_sub is not null;
    end if;
  exception when others then
    raise warning 'doc_share_queue_revocation: % (%)', sqlerrm, sqlstate;
  end;
  return old;
end;
$$;

-- Turning the tree on or off (0054), for any org but a Privat space. On: the flag, the first group
-- when there is none, and every admin-linked person without a place put in it. Off: the flag only
-- (every non-private meeting opens to every member; a Privat möte keeps its rule).
create or replace function public.set_org_groups(p_org_id uuid, p_on boolean, p_root_name text)
returns boolean
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_root uuid;
  v_name text := left(btrim(coalesce(p_root_name, '')), 40);
begin
  if p_on is null or not public.is_org_admin(p_org_id) then
    return false;
  end if;
  perform 1 from public.orgs o where o.id = p_org_id and o.kind <> 'privat' for update;
  if not found then
    return false;
  end if;
  if not p_on then
    update public.orgs set groups_enabled = false where id = p_org_id;
    return true;
  end if;
  select g.id into v_root from public.groups g
  where g.org_id = p_org_id and g.archived_at is null and g.parent_group_id is null
  order by g.position, g.created_at
  limit 1;
  if v_root is null then
    if length(v_name) < 1 or position(chr(10) in v_name) > 0 then
      return false;
    end if;
    insert into public.groups (org_id, name) values (p_org_id, v_name) returning id into v_root;
  end if;
  update public.people p set group_id = v_root
  where p.org_id = p_org_id and p.member_user_id is not null and p.self_linked_at is null
    and (p.group_id is null or exists (select 1 from public.groups g where g.id = p.group_id and g.archived_at is not null));
  update public.orgs set groups_enabled = true where id = p_org_id;
  return true;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Customers (0050) in any org that turned them on.

create or replace function public.customer_for_domain(p_org_id uuid, p_domain text, p_name text)
returns uuid
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_id uuid;
  v_domain text := lower(btrim(p_domain));
  v_name text := left(btrim(coalesce(nullif(btrim(p_name), ''), v_domain)), 80);
begin
  if not exists (select 1 from public.orgs o where o.id = p_org_id and o.kind <> 'privat' and o.customers_enabled) then
    return null;
  end if;
  select c.id into v_id from public.contexts c where c.org_id = p_org_id and c.domain = v_domain;
  if v_id is not null then
    return v_id;
  end if;
  if exists (select 1 from public.contexts c where c.org_id = p_org_id and lower(btrim(c.name)) = lower(v_name)) then
    v_name := left(v_domain, 80);
  end if;
  insert into public.contexts (org_id, name, domain)
  values (p_org_id, v_name, v_domain)
  on conflict (org_id, domain) where domain is not null do nothing
  returning id into v_id;
  if v_id is null then
    select c.id into v_id from public.contexts c where c.org_id = p_org_id and c.domain = v_domain;
  end if;
  return v_id;
end;
$$;

-- Is this a customer list (any org but a Privat space)? The Företag's contexts rules (0050) apply.
create function public.org_contexts_are_customers(p_org_id uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$ select exists (select 1 from public.orgs o where o.id = p_org_id and o.kind <> 'privat') $$;
revoke all on function public.org_contexts_are_customers(uuid) from public, anon;
grant execute on function public.org_contexts_are_customers(uuid) to authenticated, service_role;

drop policy contexts_select on public.contexts;
create policy contexts_select on public.contexts for select to authenticated
  using (
    public.is_org_member(org_id)
    and (
      not public.org_contexts_are_customers(org_id)
      or public.is_org_admin(org_id)
      or exists (select 1 from public.meetings mt where mt.context_id = contexts.id and public.can_see_meeting(mt.id))
    )
  );
drop policy contexts_update on public.contexts;
create policy contexts_update on public.contexts for update to authenticated
  using (public.is_org_member(org_id) and (not public.org_contexts_are_customers(org_id) or public.is_org_admin(org_id)))
  with check (public.is_org_member(org_id) and (not public.org_contexts_are_customers(org_id) or public.is_org_admin(org_id)));
drop policy contexts_delete on public.contexts;
create policy contexts_delete on public.contexts for delete to authenticated
  using (
    public.is_org_member(org_id)
    and not public.org_contexts_are_customers(org_id)
    and not exists (
      select 1 from public.meetings mt where mt.context_id = contexts.id and mt.status in ('live', 'ending')
    )
  );

-- ---------------------------------------------------------------------------------------------
-- Creating: limits (0063) count a förening and an "annat" together; a company is never counted.

create or replace function public.orgs_limit_per_creator()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.created_by is null or new.kind = 'privat' then
    return new;
  end if;
  perform pg_advisory_xact_lock(hashtext('orgs_limit:' || new.created_by::text));
  if new.kind in ('forening', 'annat') and coalesce(auth.role(), '') <> 'service_role' then
    if (select count(*) from public.orgs o where o.created_by = new.created_by and o.kind in ('forening', 'annat')) >= 10 then
      raise exception 'org limit reached: max 10 orgs per user' using errcode = 'P0001';
    end if;
    if (select count(*) from public.org_creations c where c.user_id = new.created_by and c.kind in ('forening', 'annat')) >= 30 then
      raise exception 'org creation cap reached: max 30 orgs ever per user' using errcode = 'P0001';
    end if;
  end if;
  insert into public.org_creations (org_id, user_id, kind) values (new.id, new.created_by, new.kind);
  return new;
end;
$$;

-- A new "annat" org for the caller (the tree on by the trigger above): the creator becomes admin
-- (orgs_add_creator_as_admin) with a person row in the top group, like a company (create_foretag).
-- The förening limits apply (the trigger reads auth.role(), the caller's). Null on bad input.
create function public.create_annat(p_name text, p_root_name text, p_person_name text)
returns uuid
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_org uuid;
  v_root uuid;
begin
  if v_user is null or length(btrim(coalesce(p_name, ''))) not between 1 and 100 then
    return null;
  end if;
  insert into public.orgs (name, kind, created_by)
  values (btrim(p_name), 'annat', v_user)
  returning id into v_org;
  insert into public.groups (org_id, name) values (v_org, left(btrim(coalesce(nullif(btrim(p_root_name), ''), 'Alla')), 40))
  returning id into v_root;
  insert into public.people (org_id, name, member_user_id, group_id)
  values (v_org, left(btrim(coalesce(nullif(btrim(p_person_name), ''), 'Admin')), 100), v_user, v_root);
  return v_org;
end;
$$;
revoke all on function public.create_annat(text, text, text) from public, anon;
grant execute on function public.create_annat(text, text, text) to authenticated;
