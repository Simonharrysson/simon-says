-- "Ladda upp" (no Google Drive): where a förening's meeting documents live.
--
-- * orgs.doc_mode: 'drive' (today: every meeting gets a Google Doc) or 'simon_says' (no Doc: the
--   notes live in Simon Says only, like a Privat recording since 0045, and the meeting page offers
--   "Ladda ner" as Word and PDF). Admins change it (column grant; orgs_update lets admins only).
--   Additive: every existing org stays 'drive'.
-- * a private storage bucket `protocol-uploads` for old minutes an admin uploads (PDF, DOCX, TXT,
--   at most 10 MB each). Objects live at `<org id>/<uuid>.<pdf|docx|txt>` (the name is checked
--   here, never trusted from the client), only the org's admins read, write or delete them, and the
--   server deletes each one once its text is read into the history (0032). Nothing is ever served
--   from the bucket: no public URL, no transformation.

alter table public.orgs
  add column doc_mode text not null default 'drive' check (doc_mode in ('drive', 'simon_says'));
grant update (doc_mode) on table public.orgs to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'protocol-uploads',
  'protocol-uploads',
  false,
  10485760,
  array['application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'text/plain']
)
on conflict (id) do update
  set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- The org an upload's object name belongs to: `<uuid>/<uuid>.(pdf|docx|txt)` only; anything else
-- is null (so a bad name is refused, never a cast error).
create function public.protocol_upload_org(p_name text)
returns uuid
language sql immutable set search_path = ''
as $$
  select case
    when p_name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(pdf|docx|txt)$'
    then split_part(p_name, '/', 1)::uuid
  end;
$$;
revoke all on function public.protocol_upload_org(text) from public, anon;
grant execute on function public.protocol_upload_org(text) to authenticated, service_role;

-- Admins of the org only, for every operation (members never see a förening's raw old minutes).
create policy protocol_uploads_select on storage.objects for select to authenticated
  using (bucket_id = 'protocol-uploads' and public.is_org_admin(public.protocol_upload_org(name)));
create policy protocol_uploads_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'protocol-uploads' and public.is_org_admin(public.protocol_upload_org(name)));
create policy protocol_uploads_delete on storage.objects for delete to authenticated
  using (bucket_id = 'protocol-uploads' and public.is_org_admin(public.protocol_upload_org(name)));

-- Uploads the browser left behind (a closed tab mid-import): the cron removes them through the
-- storage API once they are two hours old. Service role only; names only, never the content.
create function public.stale_protocol_uploads()
returns setof text
language sql stable security definer set search_path = ''
as $$
  select o.name from storage.objects o
  where o.bucket_id = 'protocol-uploads' and o.created_at < now() - interval '2 hours'
  order by o.created_at
  limit 500;
$$;
revoke all on function public.stale_protocol_uploads() from public, anon, authenticated;
grant execute on function public.stale_protocol_uploads() to service_role;

-- Rate limits on the upload route (per org, per hour): `start` (a signed upload URL) 30, `parse`
-- (a file read back and its text extracted: the read step and each meeting's import) 200. The
-- import's Claude calls keep their own 60 per 24 h (0032). Rows are the claims; nobody reads them
-- directly (RLS on, no policies). Admins claim through the function, which checks them.
create table public.protocol_upload_claims (
  id bigint generated always as identity primary key,
  org_id uuid not null references public.orgs on delete cascade,
  kind text not null check (kind in ('start', 'parse')),
  claimed_at timestamptz not null default now()
);
create index protocol_upload_claims_recent on public.protocol_upload_claims (org_id, kind, claimed_at);
alter table public.protocol_upload_claims enable row level security;

create function public.claim_protocol_upload(p_org_id uuid, p_kind text)
returns boolean
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_limit int := case p_kind when 'start' then 30 when 'parse' then 200 end;
begin
  if not public.is_org_admin(p_org_id) then
    raise exception 'only org admins can upload minutes' using errcode = '42501';
  end if;
  if v_limit is null then
    raise exception 'unknown upload step' using errcode = '22023';
  end if;
  -- One claim at a time per org: two requests never both take the last one.
  perform pg_advisory_xact_lock(hashtext('protocol_upload:' || p_org_id::text));
  if (select count(*) from public.protocol_upload_claims c
      where c.org_id = p_org_id and c.kind = p_kind and c.claimed_at > now() - interval '1 hour') >= v_limit then
    return false;
  end if;
  insert into public.protocol_upload_claims (org_id, kind) values (p_org_id, p_kind);
  delete from public.protocol_upload_claims c where c.org_id = p_org_id and c.claimed_at < now() - interval '1 day';
  return true;
end;
$$;
revoke all on function public.claim_protocol_upload(uuid, text) from public, anon;
grant execute on function public.claim_protocol_upload(uuid, text) to authenticated;

-- Imported old minutes (0032), uploaded or from Drive, are org-wide text: with the tree on (a
-- Företag, or a förening with groups, 0054) they would step around who may see which meeting.
-- One rule: every member reads them while the tree is off; with it on, admins only. The same for
-- the protocols (their dates) and the items (their lines); writes stay admins-only (0032).
drop policy history_protocols_select on public.history_protocols;
drop policy history_items_select on public.history_items;
create policy history_protocols_select on public.history_protocols for select to authenticated
  using (public.is_org_admin(org_id) or (public.is_org_member(org_id) and not public.org_has_tree(org_id)));
create policy history_items_select on public.history_items for select to authenticated
  using (public.is_org_admin(org_id) or (public.is_org_member(org_id) and not public.org_has_tree(org_id)));
