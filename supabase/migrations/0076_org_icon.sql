-- The org icon (Slack-style): ONE square icon, edited on upload. The rendered 512×512 icon keeps
-- living at `org-logos/<org id>/logo` (0035, so every existing logo keeps working); this adds what
-- "Redigera ikon" needs to re-open the editor on the ORIGINAL upload with the last crop:
--
-- * a private bucket `org-icon-originals`, one object per org at `<org id>/original` (PNG/JPEG/
--   WebP, at most 3 MB, re-encoded by the route): admins of the org read and write it (members
--   only ever see the rendered icon);
-- * orgs.icon_original_at (there is an original; versions its URL), orgs.icon_crop (the crop:
--   {cx, cy, zoom}, see lib/orgs/icon.ts) and orgs.icon_bg ('transparent' or '#rrggbb').
--
-- Strictly additive and backward compatible: a new bucket, new nullable columns old code never
-- names, new policies on the new bucket only. 0071's logo_aspect stays in the table, unused.
-- (0075 belongs to another branch; this is 0076.)

alter table public.orgs
  add column icon_original_at timestamptz,
  add column icon_crop jsonb constraint orgs_icon_crop_shape check (icon_crop is null or (jsonb_typeof(icon_crop) = 'object' and octet_length(icon_crop::text) <= 200)),
  add column icon_bg text constraint orgs_icon_bg_value check (icon_bg is null or icon_bg ~ '^(transparent|#[0-9a-f]{6})$');

-- Admins write them through the logo route as themselves, like logo_updated_at (0035).
grant update (icon_original_at, icon_crop, icon_bg) on table public.orgs to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('org-icon-originals', 'org-icon-originals', false, 3145728, array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do update
  set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- The org an object name belongs to: `<uuid>/original` only; anything else is null (refused).
create function public.org_icon_original_org(p_name text)
returns uuid
language sql immutable set search_path = ''
as $$
  select case
    when p_name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/original$'
    then split_part(p_name, '/', 1)::uuid
  end;
$$;
revoke all on function public.org_icon_original_org(text) from public, anon;
grant execute on function public.org_icon_original_org(text) to authenticated, service_role;

-- Read: admins only (only "Redigera ikon" needs the original; members see the rendered icon).
create policy org_icon_originals_select on storage.objects for select to authenticated
  using (bucket_id = 'org-icon-originals' and public.is_org_admin(public.org_icon_original_org(name)));
create policy org_icon_originals_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'org-icon-originals' and public.is_org_admin(public.org_icon_original_org(name)));
create policy org_icon_originals_update on storage.objects for update to authenticated
  using (bucket_id = 'org-icon-originals' and public.is_org_admin(public.org_icon_original_org(name)))
  with check (bucket_id = 'org-icon-originals' and public.is_org_admin(public.org_icon_original_org(name)));
create policy org_icon_originals_delete on storage.objects for delete to authenticated
  using (bucket_id = 'org-icon-originals' and public.is_org_admin(public.org_icon_original_org(name)));
