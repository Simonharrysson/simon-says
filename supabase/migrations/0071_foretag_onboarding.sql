-- Kom igång for a Företag (todo: "i didn't get an onboarding for my second company"): the same
-- org_onboarding row (0035; the orgs_start_onboarding trigger already gives every new org one,
-- companies included), with the company's own steps. Additive: the two checks only widen, so every
-- existing row stays valid and the förening steps are unchanged.
--   Förening: namn, styrelsen, mapp, format, protokoll, roster (0035).
--   Företag:  namn, personer, kalender, mapp, ai.

alter table public.org_onboarding drop constraint if exists org_onboarding_done_check;
alter table public.org_onboarding drop constraint if exists org_onboarding_skipped_check;

alter table public.org_onboarding
  add constraint org_onboarding_done_check
    check (done <@ array['namn', 'styrelsen', 'mapp', 'format', 'protokoll', 'roster', 'personer', 'kalender', 'ai']::text[]),
  add constraint org_onboarding_skipped_check
    check (skipped <@ array['namn', 'styrelsen', 'mapp', 'format', 'protokoll', 'roster', 'personer', 'kalender', 'ai']::text[]);
