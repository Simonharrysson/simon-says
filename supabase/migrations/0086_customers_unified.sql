-- Kunder as the ONE customer view (2026-12-01): every customer or subject in the briefs (0083) is a
-- customer record (a `contexts` row, the customers model of 0050/0072), linked to the calendar
-- customers by name and domain. Strictly additive and backward compatible: new nullable columns,
-- a new table, policies that keep every existing row's visibility (tier null = the 0072 rules),
-- and the name index split so two admins' private imports may name the same customer.
--
-- - contexts.tier: who may read a customer born from the briefs, the briefs' own tiers (0083):
--   'alla' every member, 'admins' admins, 'user:<id>' that admin only (their "Bara jag" imports).
--   null = a calendar customer or a Privat context, read as before (0050/0072). A customer whose
--   meeting the viewer can see stays readable through that meeting, whatever the tier.
-- - contexts.website: the customer's own site (a host name: from a calendar guest's domain, a site
--   named in the notes, or typed by an admin); contexts.logo_at / logo_tried_at: the stored icon
--   (`org-logos/<org id>/customers/<context id>`, written and served by the server only) and the
--   last fetch attempt (so a site without an icon is not asked on every page view).
-- - customer_done: "Gjort ✓" on a brief line (a promise from the notes): stored per brief tier with
--   the line's item key, so the line is hidden at once and the next build knows it was done. Read
--   with the brief's own tier rules; written by the server (service role) after it found the line
--   in the viewer's own briefs.
-- - customer_unlinks: "Inte denna kund" (admins): a brief subject that must never be linked to that
--   customer again (written by the server after it checked the admin; read by the server only).
-- - customer_for_domain: a calendar guest's domain adopts a SHARED customer of the same name that
--   has no domain yet (one the briefs made for everyone), instead of making a second one named by
--   the domain. It never changes a tier and never touches a private ('admins' or 'user:') row.

alter table public.contexts
  add column tier text check (tier is null or tier in ('alla', 'admins') or tier ~ '^user:[0-9a-f-]{36}$'),
  add column website text check (website is null or (length(website) between 3 and 253 and website ~ '^[a-z0-9.-]+\.[a-z]{2,}$')),
  add column logo_at timestamptz,
  add column logo_tried_at timestamptz;

-- One name per org, except that each admin's private customers ('user:<id>') have their own names.
create unique index contexts_org_name_shared_idx on public.contexts (org_id, lower(btrim(name)))
  where tier is null or tier !~ '^user:';
create unique index contexts_org_name_user_idx on public.contexts (org_id, tier, lower(btrim(name)))
  where tier ~ '^user:';
drop index public.contexts_org_name_idx;

-- Who reads a customer: Privat as before; a calendar customer (tier null) as in 0072; a customer
-- from the briefs by its tier; and anyone who can see a meeting with it.
drop policy contexts_select on public.contexts;
create policy contexts_select on public.contexts for select to authenticated
  using (
    public.is_org_member(org_id)
    and (
      not public.org_contexts_are_customers(org_id)
      or (tier is null and public.is_org_admin(org_id))
      or tier = 'alla'
      or (tier = 'admins' and public.is_org_admin(org_id))
      or (tier = 'user:' || (select auth.uid())::text and public.is_org_admin(org_id))
      or exists (select 1 from public.meetings mt where mt.context_id = contexts.id and public.can_see_meeting(mt.id))
    )
  );
-- Renamed by admins who can read it (a private customer only by its own admin).
drop policy contexts_update on public.contexts;
create policy contexts_update on public.contexts for update to authenticated
  using (
    public.is_org_member(org_id)
    and (not public.org_contexts_are_customers(org_id) or public.is_org_admin(org_id))
    and (tier is null or tier in ('alla', 'admins') or tier = 'user:' || (select auth.uid())::text)
  )
  with check (
    public.is_org_member(org_id)
    and (not public.org_contexts_are_customers(org_id) or public.is_org_admin(org_id))
    and (tier is null or tier in ('alla', 'admins') or tier = 'user:' || (select auth.uid())::text)
  );

-- A private customer goes when its admin stops being one (like 0083's user briefs). Meetings are
-- never deleted with it (context_id cascades): one with meetings stays, read through its meetings.
create function public.org_members_drop_user_customers()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'DELETE' or (old.role = 'admin' and new.role is distinct from 'admin') then
    delete from public.contexts c
     where c.org_id = old.org_id and c.tier = 'user:' || old.user_id::text
       and not exists (select 1 from public.meetings mt where mt.context_id = c.id);
    delete from public.customer_done d where d.org_id = old.org_id and d.tier = 'user:' || old.user_id::text;
  end if;
  return null;
end;
$$;
revoke all on function public.org_members_drop_user_customers() from public, anon, authenticated;

create table public.customer_done (
  org_id uuid not null references public.orgs on delete cascade,
  tier text not null check (tier in ('alla', 'admins') or tier ~ '^user:[0-9a-f-]{36}$'),
  -- The meeting the line comes from: an imported protocol's id or a Simon Says meeting's id.
  source_id uuid not null,
  -- The history item's key (lib/history/briefs-input.ts itemKey: a hash of its text).
  item text not null check (item ~ '^[0-9a-f]{16}$'),
  done_by uuid references auth.users on delete set null,
  done_at timestamptz not null default now(),
  primary key (org_id, tier, source_id, item)
);
create index customer_done_org_idx on public.customer_done (org_id, tier);
alter table public.customer_done enable row level security;
revoke all on table public.customer_done from anon, authenticated, service_role;
grant select, insert, update, delete on table public.customer_done to service_role;
grant select on table public.customer_done to authenticated;
create policy customer_done_select on public.customer_done for select to authenticated
  using (
    public.is_org_member(org_id)
    and (
      tier = 'alla'
      or (tier = 'admins' and public.is_org_admin(org_id))
      or (tier = 'user:' || (select auth.uid())::text and public.is_org_admin(org_id))
    )
  );

create trigger org_members_drop_user_customers
  after update of role or delete on public.org_members
  for each row execute function public.org_members_drop_user_customers();

create table public.customer_unlinks (
  org_id uuid not null references public.orgs on delete cascade,
  context_id uuid not null references public.contexts on delete cascade,
  -- The subject as lib/customers/match.ts normName writes it.
  subject text not null check (length(subject) between 1 and 80),
  created_by uuid references auth.users on delete set null,
  created_at timestamptz not null default now(),
  primary key (context_id, subject)
);
create index customer_unlinks_org_idx on public.customer_unlinks (org_id);
alter table public.customer_unlinks enable row level security;
revoke all on table public.customer_unlinks from anon, authenticated, service_role;
grant select, insert, update, delete on table public.customer_unlinks to service_role;

-- The calendar path (0050/0072): adopt a same-name SHARED customer without a domain before
-- creating one. Never a private one, never a tier change: a calendar meeting makes its customer
-- readable by everyone who sees the meeting, so it may only be one every member already reads
-- ('alla') or a calendar customer (null).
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
  select c.id into v_id from public.contexts c
   where c.org_id = p_org_id and c.domain is null and lower(btrim(c.name)) = lower(v_name)
     and (c.tier is null or c.tier = 'alla')
   order by (c.tier is null) desc, c.created_at
   limit 1
   for update;
  if v_id is not null then
    update public.contexts set domain = v_domain, website = coalesce(website, v_domain) where id = v_id;
    return v_id;
  end if;
  if exists (select 1 from public.contexts c where c.org_id = p_org_id and lower(btrim(c.name)) = lower(v_name) and (c.tier is null or c.tier !~ '^user:')) then
    v_name := left(v_domain, 80);
  end if;
  insert into public.contexts (org_id, name, domain, website)
  values (p_org_id, v_name, v_domain, v_domain)
  on conflict (org_id, domain) where domain is not null do nothing
  returning id into v_id;
  if v_id is null then
    select c.id into v_id from public.contexts c where c.org_id = p_org_id and c.domain = v_domain;
  end if;
  return v_id;
end;
$$;
revoke all on function public.customer_for_domain(uuid, text, text) from public, anon, authenticated;
grant execute on function public.customer_for_domain(uuid, text, text) to service_role;
