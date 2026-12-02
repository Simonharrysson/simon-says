-- Drift guard (2026-12-01): realtime transcription on "auto" (multilang) now and then hears a line
-- in a language nobody spoke (Swedish as Norwegian, a burst of Hindi or Chinese). Such a line is
-- queued here; once the meeting's saved audio for it is uploaded (meeting_audio_chunks, 0079), the
-- server re-hears that audio with ElevenLabs' batch model, forced to the meeting's dominant
-- language, and replaces the line's text. The meeting is never locked to one language.
--
-- * public.drift_fixes: one row per drifted line (the segments key). Keeps the ORIGINAL text, so a
--   fix can be undone, and what replaced it. Also the queue and the per-meeting cap (counted here).
--   status: pending → working → fixed | kept (nothing better heard) | skipped (no audio / no time) |
--   failed (gave up after retries). Service role only.
-- * segments.corrected_at: set when a fix replaced the text: the live page and the transcript mark
--   the line ("rättad"). Segments stay server-only (0019): the app reads it with the service role
--   after checking the user may run the meeting.
-- * usage_daily.drift_usd + reserve_drift_spend(): the batch calls' cost goes into the same daily
--   ledger (usd, so GLOBAL_DAILY_USD sees it) with its own cap, checked and booked under one lock.
-- Strictly additive.

alter table public.segments add column corrected_at timestamptz;

create table public.drift_fixes (
  meeting_id uuid not null references public.meetings (id) on delete cascade,
  el_session_id text not null,
  segment_index int not null,
  run_index int not null,
  status text not null default 'pending' check (status in ('pending', 'working', 'fixed', 'kept', 'skipped', 'failed')),
  -- Why it was queued: 'script' (letters of another script) or 'lang' (the detected language).
  reason text not null check (reason in ('script', 'lang')),
  detected_lang text check (length(detected_lang) <= 16),
  original_text text not null check (length(original_text) between 1 and 2000),
  new_text text check (length(new_text) <= 2000),
  -- The language the audio was re-heard in (the meeting's dominant one).
  forced_lang text check (length(forced_lang) <= 16),
  usd numeric(12, 6) not null default 0,
  attempts int not null default 0 check (attempts >= 0),
  claimed_at timestamptz,
  done_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (el_session_id, segment_index, run_index),
  foreign key (el_session_id, segment_index, run_index)
    references public.segments (el_session_id, segment_index, run_index) on delete cascade
);
create index drift_fixes_meeting_idx on public.drift_fixes (meeting_id, status);
alter table public.drift_fixes enable row level security;
revoke all on table public.drift_fixes from public, anon, authenticated, service_role;
grant select, insert, update, delete on table public.drift_fixes to service_role;

alter table public.usage_daily add column drift_usd numeric(12, 6) not null default 0;

-- True (and booked) when today's total plus p_usd stays within p_global_cap and the drift guard's
-- share within p_drift_cap. False: nothing booked, nothing to send.
create function public.reserve_drift_spend(p_org_id uuid, p_usd numeric, p_drift_cap numeric, p_global_cap numeric)
returns boolean
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_day date := (now() at time zone 'utc')::date;
  v_all numeric;
  v_drift numeric;
begin
  if p_usd is null or p_usd < 0 then return false; end if;
  -- The same lock as reserve_voice_spend (0081): both check the shared global total, so they must
  -- not interleave (two reservations each seeing room under GLOBAL_DAILY_USD).
  perform pg_advisory_xact_lock(hashtext('voice_spend'));
  select coalesce(sum(u.usd), 0), coalesce(sum(u.drift_usd), 0) into v_all, v_drift
  from public.usage_daily u where u.day = v_day;
  if v_all + p_usd > p_global_cap or v_drift + p_usd > p_drift_cap then
    return false;
  end if;
  insert into public.usage_daily as u (org_id, day, usd, drift_usd)
  values (p_org_id, v_day, p_usd, p_usd)
  on conflict (org_id, day) do update
    set usd = u.usd + excluded.usd, drift_usd = u.drift_usd + excluded.drift_usd;
  return true;
end;
$$;
revoke all on function public.reserve_drift_spend(uuid, numeric, numeric, numeric) from public, anon, authenticated;
grant execute on function public.reserve_drift_spend(uuid, numeric, numeric, numeric) to service_role;
