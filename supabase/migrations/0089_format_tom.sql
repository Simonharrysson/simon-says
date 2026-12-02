-- The Nästa möte card's "Tom" template (lib/formats/standard.ts TOM): a near-blank standard
-- format. Strictly additive: a wider format_profiles.kind check (old code never writes 'tom').

alter table public.format_profiles drop constraint if exists format_profiles_kind_check;
alter table public.format_profiles add constraint format_profiles_kind_check
  check (kind in ('veckomote', 'styrelseprotokoll', 'enkel', 'learned', 'arsmote', 'tom'));
