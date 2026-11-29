-- Security review of PR #81: when someone leaves an org, is removed, or changes role, the meeting
-- Doc access Simon Says gave them must be taken away even if the request that did it dies before
-- its after() pass runs. Until now only the server action scheduled that pass (best effort, no
-- retry); a person-row change was already queued (0053). This queues the org for the 5-minute cron
-- (foretag_reconcile_queue, 0053; every kind but Privat since 0072) on every membership delete and
-- role change, however it happened (remove_member, leave_org, set_member_role, the service role).
-- Additive: one function and one trigger; nothing else changes. The queue write never fails the
-- membership change (a warning instead), and an org being deleted (its members go with it) queues
-- nothing (queue_foretag_reconcile finds no org row).

create function public.org_members_queue_reconcile()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  begin
    if tg_op = 'DELETE' then
      perform public.queue_foretag_reconcile(old.org_id);
    elsif new.role is distinct from old.role then
      perform public.queue_foretag_reconcile(new.org_id);
    end if;
  exception when others then
    raise warning 'org_members_queue_reconcile: % (%)', sqlerrm, sqlstate;
  end;
  return null;
end;
$$;
revoke execute on function public.org_members_queue_reconcile() from public, anon, authenticated;

create trigger org_members_queue_reconcile
  after delete or update of role on public.org_members
  for each row execute function public.org_members_queue_reconcile();
