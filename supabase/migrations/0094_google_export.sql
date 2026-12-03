-- 0094: Google as an optional export (spec 2026-12-02 "The protocol lives in Simon Says" §5, PR D).
-- Every org's protocol is the Simon Says document; a new meeting never gets a live Google Doc.
-- "Spara i Google Docs" copies the final protocol ONCE, when the meeting ends, into a new Doc in
-- the org's meeting folder. Additive and backward compatible: old meetings keep their doc_id (and
-- their "Öppna dokumentet" link); nothing here touches them.
--
-- * orgs.google_export: the org setting, off by default for every org (also those that used
--   Google before: doc_mode 'drive' was the default, so it says nothing about a wish to export).
--   Admins change it (column grant; orgs_update lets admins only, 0002).
-- * meetings.google_export_*: the one export of a meeting. Never meetings.doc_id: a Doc there is
--   a live Doc to the tick, the resume cron, line edits and delete. Written by the server only
--   (authenticated has no update on meetings); members read them as they read the meeting.
--   status: 'pending' (claimed, being written), 'done' (google_export_doc_id set), 'failed'.
--   google_export_doc_id is stored as soon as the Doc exists (still 'pending'), so an attempt that
--   died mid-write leaves its Doc's id behind and the next claim trashes it before writing anew.
-- * claim_google_export: the atomic claim, so a retry, a second click or the cron's end attempt
--   can never make a second Doc. A 'pending' claim older than 10 minutes (the process died while
--   writing) may be taken again (the page shows it as failed); 'done' never.

alter table public.orgs
  add column if not exists google_export boolean not null default false;
grant update (google_export) on table public.orgs to authenticated;

alter table public.meetings
  add column if not exists google_export_status text check (google_export_status in ('pending', 'done', 'failed')),
  add column if not exists google_export_doc_id text,
  add column if not exists google_export_at timestamptz;

-- * meetings.test_fixture: a Testmöte replaying the fictional club ("Testmöte med dagordning"):
--   its people are the fixture's, never the org's (Ruling 38). Before PR D that was agenda_doc on a
--   Testmöte; with no agenda Doc any more the flag says it. Set only by the server's Testmöte start.
alter table public.meetings
  add column if not exists test_fixture boolean not null default false;

create function public.claim_google_export(p_meeting_id uuid)
returns boolean
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_claimed uuid;
begin
  update public.meetings m
  set google_export_status = 'pending', google_export_at = now()
  where m.id = p_meeting_id
    and m.status = 'done'
    and (
      m.google_export_status is null
      or m.google_export_status = 'failed'
      or (m.google_export_status = 'pending' and m.google_export_at < now() - interval '10 minutes')
    )
  returning m.id into v_claimed;
  return v_claimed is not null;
end;
$$;
revoke all on function public.claim_google_export(uuid) from public, anon, authenticated;
grant execute on function public.claim_google_export(uuid) to service_role;
