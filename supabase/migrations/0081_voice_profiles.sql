-- Röster (2026-11-30): Simon Says recognises who is speaking, with pyannoteAI voiceprints.
--
-- Each person enrols their OWN voice under Konto → "Din röst" (that is also their explicit art. 9
-- consent, versioned). During a meeting every saved 30 s audio chunk (0079) is matched against the
-- voiceprints of the förening's enrolled members; a confident match names the transcript line.
--
-- * voice_profiles: one per user. The voiceprint is encrypted by the app (AES-GCM, TOKEN_ENC_KEY,
--   lib/crypto.ts) before it gets here. RLS on, no policies and no grants to anon or authenticated:
--   only the service role reads or writes the table. A signed-in user sees only whether they are
--   enrolled (my_voice_profile, never the voiceprint) and can delete their own row at once
--   (delete_my_voice_profile). The raw enrolment sample is never stored anywhere.
-- * audio_voice_jobs: the queue of chunks sent to pyannote's /identify (one per chunk, leased like
--   foretag_reconcile_queue). Service role only. Goes with the chunk (and so with the meeting).
-- * voice_turns: what a job found: who spoke from when to when (browser wall clock, already
--   aligned), with pyannote's confidence (only ≥ 50 is kept). Service role only. Transcript lines
--   get their speaker from these at read time (lib/voice/align.ts), so a line that arrives after
--   the result is still matched. Deleting a voice profile deletes that person's turns too.
-- * segments.wall_start_at: when the line was said, by the browser's clock (the same clock as
--   meeting_audio_chunks.started_at). Null for lines from an older page.
-- * speaker_map.named_by: 'human' (named on the live page, PATCH) or 'round' (the name round).
--   A human's name beats a voice match, which beats the name round. Null (rows from before this
--   migration) counts as human.
-- * usage_daily.voice_usd: pyannote's share of the day's spend (also counted in usd, so the global
--   daily cap sees it).
-- * people.voice_consent_at (0035, ticked by an admin) is no longer a legal basis for anything:
--   the column stays (nothing is dropped), the app no longer writes or reads it.
-- Strictly additive: the old app ignores every new column and table.

-- ---------------------------------------------------------------------------------------------
-- voice_profiles

create table public.voice_profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  voiceprint_enc text not null check (length(voiceprint_enc) between 10 and 20000),
  model text not null default 'precision-2' check (model in ('precision-2')),
  consent_at timestamptz not null,
  consent_version text not null check (length(consent_version) between 1 and 40),
  created_at timestamptz not null default now()
);
alter table public.voice_profiles enable row level security;
revoke all on table public.voice_profiles from public, anon, authenticated, service_role;
grant select, insert, update, delete on table public.voice_profiles to service_role;

-- The signed-in user's own state: enrolled or not, since when, under which consent text.
create function public.my_voice_profile()
returns table (enrolled boolean, created_at timestamptz, consent_version text)
language sql stable security definer set search_path = ''
as $$
  select true, v.created_at, v.consent_version from public.voice_profiles v where v.user_id = auth.uid()
  union all
  select false, null::timestamptz, null::text
  where not exists (select 1 from public.voice_profiles v where v.user_id = auth.uid());
$$;
revoke all on function public.my_voice_profile() from public, anon, authenticated;
grant execute on function public.my_voice_profile() to authenticated, service_role;

-- "Ta bort min röst": the user's own row, at once (and with it their matches, trigger below).
create function public.delete_my_voice_profile()
returns boolean
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_n int;
begin
  if auth.uid() is null then return false; end if;
  delete from public.voice_profiles v where v.user_id = auth.uid();
  get diagnostics v_n = row_count;
  return v_n > 0;
end;
$$;
revoke all on function public.delete_my_voice_profile() from public, anon, authenticated;
grant execute on function public.delete_my_voice_profile() to authenticated;

-- How many of the förening's members have enrolled (a number, never who): for its members only.
create function public.org_voice_count(p_org_id uuid)
returns int
language sql stable security definer set search_path = ''
as $$
  select case when public.is_org_member(p_org_id) then (
    select count(*)::int from public.org_members m
    join public.voice_profiles v on v.user_id = m.user_id
    where m.org_id = p_org_id
  ) end;
$$;
revoke all on function public.org_voice_count(uuid) from public, anon, authenticated;
grant execute on function public.org_voice_count(uuid) to authenticated;

-- Whose voices a meeting is matched against: members of its org with a profile (a Privat space:
-- only the person who recorded). At most 50 (pyannote's limit), oldest profiles first.
create function public.voice_candidates(p_meeting_id uuid)
returns table (user_id uuid, voiceprint_enc text)
language sql stable security definer set search_path = ''
as $$
  select v.user_id, v.voiceprint_enc
  from public.meetings mt
  join public.orgs o on o.id = mt.org_id
  join public.org_members m on m.org_id = mt.org_id
  join public.voice_profiles v on v.user_id = m.user_id
  where mt.id = p_meeting_id
    and (o.kind <> 'privat' or m.user_id = mt.started_by)
  order by v.created_at, v.user_id
  limit 50;
$$;
revoke all on function public.voice_candidates(uuid) from public, anon, authenticated;
grant execute on function public.voice_candidates(uuid) to service_role;

-- Does a meeting have anyone to match against? (The upload hook asks before it queues a job.)
create function public.voice_candidate_count(p_meeting_id uuid)
returns int
language sql stable security definer set search_path = ''
as $$
  select count(*)::int from public.voice_candidates(p_meeting_id);
$$;
revoke all on function public.voice_candidate_count(uuid) from public, anon, authenticated;
grant execute on function public.voice_candidate_count(uuid) to service_role;

-- The names a matched user goes by in a meeting's org: their person in it (linked), else their
-- account's name; never derived from the e-mail address (null: no voice name, the label stays).
-- person_id for the live page's "Stämmer".
create function public.voice_names(p_meeting_id uuid, p_user_ids uuid[])
returns table (user_id uuid, name text, person_id uuid)
language sql stable security definer set search_path = ''
as $$
  select u.id,
    coalesce(
      (select p.name from public.people p where p.org_id = mt.org_id and p.member_user_id = u.id order by p.id limit 1),
      nullif(btrim(u.raw_user_meta_data ->> 'full_name'), ''),
      nullif(btrim(u.raw_user_meta_data ->> 'name'), '')
    ),
    (select p.id from public.people p where p.org_id = mt.org_id and p.member_user_id = u.id order by p.id limit 1)
  from public.meetings mt
  join auth.users u on u.id = any(p_user_ids)
  where mt.id = p_meeting_id;
$$;
revoke all on function public.voice_names(uuid, uuid[]) from public, anon, authenticated;
grant execute on function public.voice_names(uuid, uuid[]) to service_role;

-- ---------------------------------------------------------------------------------------------
-- audio_voice_jobs

create table public.audio_voice_jobs (
  meeting_id uuid not null,
  seq int not null,
  -- pyannote's job id once submitted.
  job_id text unique check (job_id is null or length(job_id) between 1 and 200),
  status text not null default 'queued' check (status in ('queued', 'submitted', 'done', 'failed', 'skipped')),
  leased_until timestamptz,
  attempts int not null default 0,
  -- The alignment shift chosen for this chunk (lib/voice/align.ts), for the log.
  offset_ms int,
  -- Audio seconds billed (pyannote bills at least 20 s a job).
  billed_seconds int,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (meeting_id, seq),
  foreign key (meeting_id, seq) references public.meeting_audio_chunks (meeting_id, seq) on delete cascade
);
create index audio_voice_jobs_open_idx on public.audio_voice_jobs (created_at) where status in ('queued', 'submitted');
alter table public.audio_voice_jobs enable row level security;
revoke all on table public.audio_voice_jobs from public, anon, authenticated, service_role;
grant select, insert, update, delete on table public.audio_voice_jobs to service_role;

-- ---------------------------------------------------------------------------------------------
-- voice_turns

create table public.voice_turns (
  meeting_id uuid not null references public.meetings (id) on delete cascade,
  seq int not null,
  turn int not null check (turn >= 0 and turn < 1000),
  user_id uuid not null references auth.users (id) on delete cascade,
  start_at timestamptz not null,
  end_at timestamptz not null,
  confidence smallint not null check (confidence between 50 and 100),
  primary key (meeting_id, seq, turn),
  check (end_at >= start_at and end_at - start_at <= interval '10 minutes')
);
create index voice_turns_user_idx on public.voice_turns (user_id);
alter table public.voice_turns enable row level security;
revoke all on table public.voice_turns from public, anon, authenticated, service_role;
grant select, insert, update, delete on table public.voice_turns to service_role;

-- "Ta bort min röst" (or the account going) also removes every match made with that voice.
create function public.voice_profiles_delete_turns()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  delete from public.voice_turns t where t.user_id = old.user_id;
  return old;
end;
$$;
revoke all on function public.voice_profiles_delete_turns() from public, anon, authenticated;
create trigger voice_profiles_delete_turns after delete on public.voice_profiles
  for each row execute function public.voice_profiles_delete_turns();

-- A job's result, once: only while the job is still 'submitted' under this job id (the webhook and
-- the cron can't both apply it), and only for users who still have a profile (a "Ta bort min röst"
-- during the job wins). p_turns: [{turn, user_id, start_at, end_at, confidence}]. True: applied.
create function public.apply_voice_result(
  p_meeting_id uuid,
  p_seq int,
  p_job_id text,
  p_offset_ms int,
  p_billed_seconds int,
  p_turns jsonb
)
returns boolean
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_n int;
begin
  update public.audio_voice_jobs j
  set status = 'done', offset_ms = p_offset_ms, billed_seconds = coalesce(p_billed_seconds, j.billed_seconds), leased_until = null, updated_at = now()
  where j.meeting_id = p_meeting_id and j.seq = p_seq and j.job_id = p_job_id and j.status = 'submitted';
  get diagnostics v_n = row_count;
  if v_n = 0 then return false; end if;
  insert into public.voice_turns (meeting_id, seq, turn, user_id, start_at, end_at, confidence)
  select p_meeting_id, p_seq, t.turn, t.user_id, t.start_at, t.end_at, t.confidence
  from jsonb_to_recordset(coalesce(p_turns, '[]'::jsonb)) as t(turn int, user_id uuid, start_at timestamptz, end_at timestamptz, confidence smallint)
  where t.confidence >= 50
    and exists (select 1 from public.voice_profiles v where v.user_id = t.user_id)
  on conflict do nothing;
  return true;
end;
$$;
revoke all on function public.apply_voice_result(uuid, int, text, int, int, jsonb) from public, anon, authenticated;
grant execute on function public.apply_voice_result(uuid, int, text, int, int, jsonb) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Spend: pyannote's cost goes into the same ledger as ElevenLabs and Claude.

alter table public.usage_daily add column voice_usd numeric(12, 6) not null default 0;

-- Check and book in one step, under one lock, so concurrent submits can't overshoot either cap:
-- true (and booked) when today's total plus p_usd stays within p_global_cap and pyannote's share
-- within p_voice_cap. False: nothing booked, nothing to send.
create function public.reserve_voice_spend(p_org_id uuid, p_usd numeric, p_voice_cap numeric, p_global_cap numeric)
returns boolean
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_day date := (now() at time zone 'utc')::date;
  v_all numeric;
  v_voice numeric;
begin
  if p_usd is null or p_usd < 0 then return false; end if;
  perform pg_advisory_xact_lock(hashtext('voice_spend'));
  select coalesce(sum(u.usd), 0), coalesce(sum(u.voice_usd), 0) into v_all, v_voice
  from public.usage_daily u where u.day = v_day;
  if v_all + p_usd > p_global_cap or v_voice + p_usd > p_voice_cap then
    return false;
  end if;
  insert into public.usage_daily as u (org_id, day, usd, voice_usd)
  values (p_org_id, v_day, p_usd, p_usd)
  on conflict (org_id, day) do update
    set usd = u.usd + excluded.usd, voice_usd = u.voice_usd + excluded.voice_usd;
  return true;
end;
$$;
revoke all on function public.reserve_voice_spend(uuid, numeric, numeric, numeric) from public, anon, authenticated;
grant execute on function public.reserve_voice_spend(uuid, numeric, numeric, numeric) to service_role;

-- pyannote refusing us (402/403: the trial or plan ended, a revoked key): one alert a day, and no
-- further calls that day (no retry storm). The meetings carry on with ElevenLabs' labels.
create table public.voice_alerts (
  day date not null,
  kind text not null check (kind in ('access')),
  at timestamptz not null default now(),
  primary key (day, kind)
);
alter table public.voice_alerts enable row level security;
revoke all on table public.voice_alerts from public, anon, authenticated, service_role;
grant select, insert, update, delete on table public.voice_alerts to service_role;

-- True the first time today (the caller then sends the alert).
create function public.claim_voice_alert(p_kind text)
returns boolean
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_n int;
begin
  insert into public.voice_alerts (day, kind) values ((now() at time zone 'utc')::date, p_kind) on conflict do nothing;
  get diagnostics v_n = row_count;
  return v_n > 0;
end;
$$;
revoke all on function public.claim_voice_alert(text) from public, anon, authenticated;
grant execute on function public.claim_voice_alert(text) to service_role;

-- Today's (UTC) pyannote spend across all orgs.
create function public.voice_day_usd()
returns numeric
language sql stable security definer set search_path = ''
as $$
  select coalesce(sum(u.voice_usd), 0) from public.usage_daily u where u.day = (now() at time zone 'utc')::date;
$$;
revoke all on function public.voice_day_usd() from public, anon, authenticated;
grant execute on function public.voice_day_usd() to service_role;

-- ---------------------------------------------------------------------------------------------
-- speaker_map.named_by

alter table public.speaker_map add column named_by text check (named_by in ('human', 'round'));

-- ---------------------------------------------------------------------------------------------
-- segments.wall_start_at, written by ingest_segments (same signature; the new field is optional).

alter table public.segments add column wall_start_at timestamptz;

create or replace function public.ingest_segments(p_meeting_id uuid, p_rows jsonb, p_merges jsonb)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  c_runs_per_min constant int := 120;
  c_chars_per_min constant int := 20000;
  c_chars_total constant int := 600000;
  v_new_runs int;
  v_new_chars bigint;
  v_merge_labels int;
  v_recent_runs int;
  v_recent_chars bigint;
  v_total_chars bigint;
  v_stored int;
  m jsonb;
  f text;
  v_into text;
  v_cur text;
  v_hops int;
  v_known boolean;
begin
  perform pg_advisory_xact_lock(hashtext(p_meeting_id::text));

  -- Its own name (0009's _ingest_new has no wall_start_at, and a pooled session may still hold it).
  create temp table if not exists pg_temp._ingest_new2 (
    el_session_id text, segment_index int, run_index int, speaker text, text text,
    start_ms bigint, end_ms bigint, lang text, wall_start_at timestamptz
  ) on commit drop;
  truncate pg_temp._ingest_new2;

  -- New keys only (not stored yet), one row per key.
  insert into pg_temp._ingest_new2
  select distinct on (r.el_session_id, r.segment_index, r.run_index)
    r.el_session_id, r.segment_index, r.run_index, r.speaker, r.text, r.start_ms, r.end_ms, r.lang, r.wall_start_at
  from jsonb_to_recordset(p_rows) as r(
    el_session_id text, segment_index int, run_index int, speaker text, text text,
    start_ms bigint, end_ms bigint, lang text, wall_start_at timestamptz
  )
  where not exists (
    select 1 from public.segments s
    where s.el_session_id = r.el_session_id and s.segment_index = r.segment_index and s.run_index = r.run_index
  );

  select count(*), coalesce(sum(length(text)), 0) into v_new_runs, v_new_chars from pg_temp._ingest_new2;

  select count(*) into v_merge_labels from (
    select distinct mm ->> 'el_session_id' as sid, ff
    from jsonb_array_elements(p_merges) mm, jsonb_array_elements_text(mm -> 'from') ff
  ) x;

  select count(*), coalesce(sum(length(text)), 0) into v_recent_runs, v_recent_chars
  from public.segments where meeting_id = p_meeting_id and created_at > now() - interval '60 seconds';
  select coalesce(sum(length(text)), 0) into v_total_chars from public.segments where meeting_id = p_meeting_id;

  if v_recent_runs + v_new_runs + v_merge_labels > c_runs_per_min then
    return jsonb_build_object('status', 'rate_limited');
  end if;
  if v_recent_chars + v_new_chars > c_chars_per_min then
    return jsonb_build_object('status', 'chars_per_min');
  end if;
  if v_total_chars + v_new_chars > c_chars_total then
    return jsonb_build_object('status', 'chars_total');
  end if;

  -- Merges: every `from` label must have appeared in that session's segments (stored or in
  -- this batch); no cycles.
  for m in select * from jsonb_array_elements(p_merges) loop
    v_into := m ->> 'into';
    for f in select jsonb_array_elements_text(m -> 'from') loop
      if f = v_into then continue; end if;
      select exists (
        select 1 from public.segments s
        where s.meeting_id = p_meeting_id and s.el_session_id = m ->> 'el_session_id' and s.speaker = f
      ) or exists (
        select 1 from pg_temp._ingest_new2 n where n.el_session_id = m ->> 'el_session_id' and n.speaker = f
      ) into v_known;
      if not v_known then
        return jsonb_build_object('status', 'unknown_speaker');
      end if;
      -- Would `into` already resolve to `f`?
      v_cur := v_into; v_hops := 0;
      while v_cur is not null and v_hops < 50 loop
        if v_cur = f then return jsonb_build_object('status', 'merge_cycle'); end if;
        select sm.merged_into_label into v_cur from public.speaker_map sm
        where sm.meeting_id = p_meeting_id and sm.el_session_id = m ->> 'el_session_id' and sm.speaker_label = v_cur;
        v_hops := v_hops + 1;
      end loop;
    end loop;
  end loop;

  insert into public.segments (meeting_id, el_session_id, segment_index, run_index, speaker, text, start_ms, end_ms, lang, wall_start_at)
  select p_meeting_id, el_session_id, segment_index, run_index, speaker, text, start_ms, end_ms, lang, wall_start_at from pg_temp._ingest_new2
  on conflict do nothing;
  get diagnostics v_stored = row_count;

  for m in select * from jsonb_array_elements(p_merges) loop
    v_into := m ->> 'into';
    for f in select jsonb_array_elements_text(m -> 'from') loop
      if f = v_into then continue; end if;
      insert into public.speaker_map (meeting_id, el_session_id, speaker_label, display_name, merged_into_label)
      values (p_meeting_id, m ->> 'el_session_id', f, f, v_into)
      on conflict (meeting_id, el_session_id, speaker_label)
      do update set merged_into_label = excluded.merged_into_label, needs_confirm = false;
    end loop;
  end loop;

  return jsonb_build_object('status', 'ok', 'stored', v_stored);
end;
$$;
revoke all on function public.ingest_segments(uuid, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.ingest_segments(uuid, jsonb, jsonb) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Enrolment attempts: each one costs a voiceprint at pyannote, so a user gets a few an hour.
-- Only when and who (no audio, no result). Kept a day.

create table public.voice_enrolments (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  at timestamptz not null default now()
);
create index voice_enrolments_user_idx on public.voice_enrolments (user_id, at);
alter table public.voice_enrolments enable row level security;
revoke all on table public.voice_enrolments from public, anon, authenticated, service_role;
grant select, insert, update, delete on table public.voice_enrolments to service_role;

-- True (and counted) when the user has had fewer than p_max attempts in the last hour.
create function public.claim_voice_enrolment(p_user_id uuid, p_max int)
returns boolean
language plpgsql volatile security definer set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtext('voice_enrol:' || p_user_id::text));
  delete from public.voice_enrolments e where e.at < now() - interval '1 day';
  if (select count(*) from public.voice_enrolments e where e.user_id = p_user_id and e.at > now() - interval '1 hour') >= p_max then
    return false;
  end if;
  insert into public.voice_enrolments (user_id) values (p_user_id);
  return true;
end;
$$;
revoke all on function public.claim_voice_enrolment(uuid, int) from public, anon, authenticated;
grant execute on function public.claim_voice_enrolment(uuid, int) to service_role;
