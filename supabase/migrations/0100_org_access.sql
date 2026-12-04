-- 0100: "Vem ser vilka möten?" moves from the create form
-- to Inställningar › Funktioner. Every new org is created as a förening ("Alla ser alla möten");
-- an admin picks the access afterwards. Additive: two new functions, nothing existing changes.
--
-- The setting, derived from (kind, groups_enabled), no new column:
-- * "Alla ser alla möten"           = groups_enabled off (set_org_groups, 0072, unchanged).
-- * "Var och en ser sin grupps möten" = groups_enabled on (set_org_groups, 0072, unchanged).
-- * "Grupper och egen kalender (test)" = kind 'foretag' (this function). The allow-list only
--   (lib/foretag/gate.ts, no DPA yet), so like create_foretag (0050) it runs as the service role
--   after the app checked the allow-list, and checks here that p_user is an admin of the org.
--
-- One way only: a förening or an "annat" org may become a Företag, never back. Back would open
-- guests (0067) and the status page again and let members edit people (0050's people RLS), so it
-- is refused. The switch only narrows who sees what: the tree's rule (0050) replaces "every
-- member sees every non-private meeting"; a Privat möte keeps its rule. Nothing is deleted:
-- meetings, people and groups stay. Two settings take a Företag's creation defaults
-- (require_task_fields off, summary_mode 'all'); the rest stay as they are.
-- A Företag keeps its own tree switch (set_org_groups, 0072): off is "Alla ser alla möten".

create function public.set_org_foretag(p_user uuid, p_org_id uuid, p_root_name text)
returns boolean
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_root uuid;
  v_name text := left(btrim(coalesce(p_root_name, '')), 40);
begin
  if p_user is null or p_org_id is null then
    return false;
  end if;
  if not exists (select 1 from public.org_members m where m.org_id = p_org_id and m.user_id = p_user and m.role = 'admin') then
    return false;
  end if;
  perform 1 from public.orgs o where o.id = p_org_id and o.kind in ('forening', 'annat') for update;
  if not found then
    return false;
  end if;
  -- The tree on, as set_org_groups(on) does (0072; that one reads auth.uid(), null here): the
  -- first group when there is none, and every admin-linked person without a place put in it.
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
  -- A Företag's creation defaults too (create_foretag, 0050): tasks are suggest-only, and the
  -- summary goes to those who can see the meeting (the app scopes a Företag's recipients).
  update public.orgs set kind = 'foretag', groups_enabled = true, require_task_fields = false, summary_mode = 'all'
  where id = p_org_id;
  -- Who sees what changed even when groups_enabled was already on (its trigger only fires on a
  -- change): Doc shares and held tasks follow (0053).
  perform public.queue_foretag_reconcile(p_org_id);
  return true;
end;
$$;
revoke all on function public.set_org_foretag(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.set_org_foretag(uuid, uuid, text) to service_role;

-- A narrower access setting (the tree on, or a Företag) can take a meeting away from someone who
-- shared it (0092's share links): their live links on meetings they can no longer see stop
-- working, as leaving the org does. Service role, called by the app right after the change. The
-- count of links revoked; -1 for a Privat space or an unknown org.
create function public.revoke_unseen_share_links(p_org_id uuid)
returns int
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_n int;
begin
  if not exists (select 1 from public.orgs o where o.id = p_org_id and o.kind <> 'privat') then
    return -1;
  end if;
  update public.meeting_share_links l
     set revoked_at = now(), revoked_by = null, token_enc = null
    from public.meetings m
   where m.id = l.meeting_id
     and m.org_id = p_org_id
     and l.revoked_at is null
     and l.created_by is not null
     and not public.foretag_can_see(l.created_by, m.id);
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function public.revoke_unseen_share_links(uuid) from public, anon, authenticated;
grant execute on function public.revoke_unseen_share_links(uuid) to service_role;
