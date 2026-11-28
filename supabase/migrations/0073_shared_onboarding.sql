-- One Kom igång for every org (Organisationer; "i didn't get an onboarding for my second company").
-- The same org_onboarding row (0035; the orgs_start_onboarding trigger already gives every new org
-- one, companies included) with the shared guide's steps, and what the org said it is in step 1
-- ("Vad är ni?"). Additive and backward compatible: the two checks only widen (every existing row
-- stays valid) and the new column is nullable. The preset only changes the guide's wording and
-- defaults; it never changes orgs.kind (no client grant, 0045) or who sees what.
--   Steps: typ, namn, styrelsen, personer, kalender, mapp, format, protokoll, roster, ai.

alter table public.org_onboarding drop constraint if exists org_onboarding_done_check;
alter table public.org_onboarding drop constraint if exists org_onboarding_skipped_check;

alter table public.org_onboarding
  add constraint org_onboarding_done_check
    check (done <@ array['typ', 'namn', 'styrelsen', 'personer', 'kalender', 'mapp', 'format', 'protokoll', 'roster', 'ai']::text[]),
  add constraint org_onboarding_skipped_check
    check (skipped <@ array['typ', 'namn', 'styrelsen', 'personer', 'kalender', 'mapp', 'format', 'protokoll', 'roster', 'ai']::text[]);

alter table public.org_onboarding
  add column preset text check (preset is null or preset in ('forening', 'foretag', 'annat'));

-- Admins write it like the steps (org_onboarding_update, 0035); members read it.
grant update (preset) on table public.org_onboarding to authenticated;
