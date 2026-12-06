-- Konto → "Din röst" follows the words with a short ElevenLabs realtime session (/api/voice/follow).
-- Its cost belongs in the same ledger as a meeting's transcription (usage_daily.seconds and .usd,
-- under GLOBAL_DAILY_HOURS and GLOBAL_DAILY_USD), never in pyannote's voice cap (voice_usd), so a
-- few accounts reading sentences can't use up voice recognition for everyone. Strictly additive:
-- one service-role function that checks and books a session's full length at once, under the same
-- lock as claim_el_session (0022), booked against no förening (like an enrolment, 0081).

create function public.reserve_follow_spend(p_seconds int, p_usd numeric, p_global_day_cap_secs bigint, p_global_usd_cap numeric)
returns boolean
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_day date := (now() at time zone 'utc')::date;
  v_open bigint;
  v_secs bigint;
  v_usd numeric;
begin
  if p_seconds is null or p_seconds <= 0 or p_usd is null or p_usd < 0 then return false; end if;
  perform pg_advisory_xact_lock(hashtext('el_global'));
  v_open := coalesce((select sum(s.max_seconds) from public.el_sessions s where s.closed_at is null and s.kind = 'live'), 0);
  select coalesce(sum(u.seconds), 0), coalesce(sum(u.usd), 0) into v_secs, v_usd from public.usage_daily u where u.day = v_day;
  -- Open meeting sessions count at their full length and price, as in claim_el_session.
  if v_secs + v_open + p_seconds > p_global_day_cap_secs
     or v_usd + v_open * (p_usd / p_seconds) + p_usd > p_global_usd_cap then
    return false;
  end if;
  insert into public.usage_daily as u (org_id, day, seconds, usd)
  values ('00000000-0000-0000-0000-000000000000', v_day, p_seconds, p_usd)
  on conflict (org_id, day) do update
    set seconds = u.seconds + excluded.seconds, usd = u.usd + excluded.usd;
  return true;
end;
$$;
revoke all on function public.reserve_follow_spend(int, numeric, bigint, numeric) from public, anon, authenticated;
grant execute on function public.reserve_follow_spend(int, numeric, bigint, numeric) to service_role;
