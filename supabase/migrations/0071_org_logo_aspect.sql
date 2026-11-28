-- The logo's shape (PR #67): a wide wordmark is no longer cropped to a square, so its tile follows
-- the logo's aspect ratio (width / height) at a fixed height, capped at 3:1 when drawn (OrgLogo).
-- The upload route reads the size from the stored image's own bytes (lib/orgs/logo.ts imageSize)
-- and saves it with logo_updated_at, so lists and headers reserve the right width server-side (no
-- layout shift). Null = unknown (logos stored before this, all square crops): drawn square.
-- Strictly additive and backward compatible: one nullable column old code never names.

alter table public.orgs
  add column logo_aspect real constraint orgs_logo_aspect_range check (logo_aspect is null or (logo_aspect >= 0.05 and logo_aspect <= 20));

-- Admins write it through the logo route as themselves, like logo_updated_at (0035).
grant update (logo_aspect) on table public.orgs to authenticated;
