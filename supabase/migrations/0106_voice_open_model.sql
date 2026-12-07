-- Röster on an open model (2026-12-07, docs/superpowers/plans/2026-12-07-open-voice-id.md).
-- pyannoteAI is gone. Voices are recognised in our own Vercel functions (Stockholm), with
-- SpeechBrain's ECAPA-TDNN, model id 'ecapa-voxceleb-1'. A voiceprint is still stored encrypted by the
-- app in voice_profiles.voiceprint_enc. Each transcript line is now scored on its own, and its
-- recognised voice is stored as a voice_turns row spanning the line. Reading is unchanged.
--
-- * voice_profiles.model also allows 'ecapa-voxceleb-1'. Old 'precision-2' rows are kept: they
--   cannot be compared with the new model, so nothing below matches them. Konto asks those
--   people to record again, which overwrites the row. Deleting works as before.
-- * New functions take the model and only see voiceprints of it: voice_candidates_for,
--   voice_candidate_count_for, org_voice_count_for and my_voice_profile_for (with the model).
--   The old ones stay for an app from before this migration, except that voice_candidates (and
--   so voice_candidate_count) now sees only 'precision-2' prints: an old deployment, rolled back
--   to, can never send a new voiceprint to pyannote.
-- * audio_voice_jobs: lines_seen (how many lines a chunk had when scored), final_at (scored again
--   after the meeting ended, for lines that came late) and final_attempts (that pass's tries).
-- * voice_turns.line_key: the line a turn is the voice of (null for older turns).
-- * apply_voice_lines: a chunk's result. It replaces that chunk's turns, so a run can be repeated,
--   and only for people whose voiceprint is of this model. Service role only.
--
-- Additive: a wider check, new columns (nullable or defaulted), new functions, and voice_candidates
-- narrowed to its own model. Nothing is dropped; voice_usd and voice_alerts stay, unused from now on.

alter table public.voice_profiles drop constraint voice_profiles_model_check;
alter table public.voice_profiles add constraint voice_profiles_model_check check (model in ('precision-2', 'ecapa-voxceleb-1'));

alter table public.audio_voice_jobs add column lines_seen int check (lines_seen is null or lines_seen >= 0);
alter table public.audio_voice_jobs add column final_at timestamptz;
-- The after-meeting pass counts its own tries (a chunk that keeps failing there is given up too).
alter table public.audio_voice_jobs add column final_attempts int not null default 0 check (final_attempts >= 0);

-- Which line a turn is the voice of ("<el_session_id>:<segment_index>:<run_index>"): a scored line's
-- voice belongs to that line only, never to a neighbour it overlaps. Null for older turns (read by
-- time, as before).
alter table public.voice_turns add column line_key text check (line_key is null or length(line_key) <= 200);

-- Rollback safety: an app from before this migration matches with pyannote through
-- voice_candidates. It must never send a voiceprint of another model there, so the old function
-- (and its count) now see only pyannote's own voiceprints. Same signature, same grants.
create or replace function public.voice_candidates(p_meeting_id uuid)
returns table (user_id uuid, voiceprint_enc text)
language sql stable security definer set search_path = ''
as $$
  select v.user_id, v.voiceprint_enc
  from public.meetings mt
  join public.orgs o on o.id = mt.org_id
  join public.org_members m on m.org_id = mt.org_id
  join public.voice_profiles v on v.user_id = m.user_id
  where mt.id = p_meeting_id
    and v.model = 'precision-2'
    and (o.kind <> 'privat' or m.user_id = mt.started_by)
  order by v.created_at, v.user_id
  limit 50;
$$;
revoke all on function public.voice_candidates(uuid) from public, anon, authenticated;
grant execute on function public.voice_candidates(uuid) to service_role;

-- Whose voices a meeting is matched against: members of its org with a voiceprint of this model
-- (a Privat space: only the person who recorded). At most 50, oldest profiles first.
create function public.voice_candidates_for(p_meeting_id uuid, p_model text)
returns table (user_id uuid, voiceprint_enc text)
language sql stable security definer set search_path = ''
as $$
  select v.user_id, v.voiceprint_enc
  from public.meetings mt
  join public.orgs o on o.id = mt.org_id
  join public.org_members m on m.org_id = mt.org_id
  join public.voice_profiles v on v.user_id = m.user_id
  where mt.id = p_meeting_id
    and v.model = p_model
    and (o.kind <> 'privat' or m.user_id = mt.started_by)
  order by v.created_at, v.user_id
  limit 50;
$$;
revoke all on function public.voice_candidates_for(uuid, text) from public, anon, authenticated;
grant execute on function public.voice_candidates_for(uuid, text) to service_role;

create function public.voice_candidate_count_for(p_meeting_id uuid, p_model text)
returns int
language sql stable security definer set search_path = ''
as $$
  select count(*)::int from public.voice_candidates_for(p_meeting_id, p_model);
$$;
revoke all on function public.voice_candidate_count_for(uuid, text) from public, anon, authenticated;
grant execute on function public.voice_candidate_count_for(uuid, text) to service_role;

-- How many of the org's members have a voiceprint of this model (a number, never who): members only.
create function public.org_voice_count_for(p_org_id uuid, p_model text)
returns int
language sql stable security definer set search_path = ''
as $$
  select case when public.is_org_member(p_org_id) then (
    select count(*)::int from public.org_members m
    join public.voice_profiles v on v.user_id = m.user_id
    where m.org_id = p_org_id and v.model = p_model
  ) end;
$$;
revoke all on function public.org_voice_count_for(uuid, text) from public, anon, authenticated;
grant execute on function public.org_voice_count_for(uuid, text) to authenticated;

-- The signed-in user's own state, with whether their voiceprint is of this model ("current": false
-- means record again). Never the voiceprint.
create function public.my_voice_profile_for(p_model text)
returns table (enrolled boolean, current boolean, created_at timestamptz, consent_version text)
language sql stable security definer set search_path = ''
as $$
  select true, v.model = p_model, v.created_at, v.consent_version from public.voice_profiles v where v.user_id = auth.uid()
  union all
  select false, false, null::timestamptz, null::text
  where not exists (select 1 from public.voice_profiles v where v.user_id = auth.uid());
$$;
revoke all on function public.my_voice_profile_for(text) from public, anon, authenticated;
grant execute on function public.my_voice_profile_for(text) to authenticated, service_role;

-- A chunk's scored lines: p_turns [{turn, user_id, start_at, end_at, confidence, line_key}]. Under
-- the job's row lock: the chunk's old turns go, the new ones (confidence ≥ 50, people with a
-- voiceprint of p_model) come in, and the job is 'done' with p_lines_seen (p_final: the
-- after-meeting pass). False when the chunk has no job (it went with its meeting), the job was given
-- up, or a first-run write arrives after the after-meeting pass already wrote (it is older).
create function public.apply_voice_lines(p_meeting_id uuid, p_seq int, p_model text, p_lines_seen int, p_final boolean, p_turns jsonb)
returns boolean
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_status text;
begin
  select j.status into v_status from public.audio_voice_jobs j
  where j.meeting_id = p_meeting_id and j.seq = p_seq for update;
  if v_status is null or v_status not in ('queued', 'done') then return false; end if;
  if not p_final and exists (select 1 from public.audio_voice_jobs j where j.meeting_id = p_meeting_id and j.seq = p_seq and j.final_at is not null) then
    return false;
  end if;
  delete from public.voice_turns t where t.meeting_id = p_meeting_id and t.seq = p_seq;
  insert into public.voice_turns (meeting_id, seq, turn, user_id, start_at, end_at, confidence, line_key)
  select p_meeting_id, p_seq, t.turn, t.user_id, t.start_at, t.end_at, t.confidence, t.line_key
  from jsonb_to_recordset(coalesce(p_turns, '[]'::jsonb)) as t(turn int, user_id uuid, start_at timestamptz, end_at timestamptz, confidence smallint, line_key text)
  where t.confidence >= 50
    and exists (select 1 from public.voice_profiles v where v.user_id = t.user_id and v.model = p_model)
  on conflict do nothing;
  update public.audio_voice_jobs j
  set status = 'done', lines_seen = p_lines_seen, leased_until = null, updated_at = now(),
      final_at = case when p_final then now() else j.final_at end
  where j.meeting_id = p_meeting_id and j.seq = p_seq;
  return true;
end;
$$;
revoke all on function public.apply_voice_lines(uuid, int, text, int, boolean, jsonb) from public, anon, authenticated;
grant execute on function public.apply_voice_lines(uuid, int, text, int, boolean, jsonb) to service_role;

-- The chunks ready to score: queued, uploaded (the server's clock) at least a while ago so their
-- lines are in, not leased, not given up; oldest first. One meeting's, or all (null).
create function public.voice_ready_jobs(p_meeting_id uuid, p_uploaded_before timestamptz, p_max_attempts int, p_limit int)
returns table (meeting_id uuid, seq int)
language sql stable security definer set search_path = ''
as $$
  select j.meeting_id, j.seq
  from public.audio_voice_jobs j
  join public.meeting_audio_chunks c on c.meeting_id = j.meeting_id and c.seq = j.seq
  where j.status = 'queued'
    and (p_meeting_id is null or j.meeting_id = p_meeting_id)
    and c.uploaded_at is not null and c.uploaded_at <= p_uploaded_before
    and (j.leased_until is null or j.leased_until < now())
    and j.attempts < p_max_attempts
  order by j.created_at
  limit least(greatest(p_limit, 1), 500);
$$;
revoke all on function public.voice_ready_jobs(uuid, timestamptz, int, int) from public, anon, authenticated;
grant execute on function public.voice_ready_jobs(uuid, timestamptz, int, int) to service_role;

-- The after-meeting pass's work: chunks scored by this pipeline (lines_seen set), not yet checked
-- again (final_at null), of meetings that ended before p_ended_before. Filtered here, before the
-- limit, so open meetings' chunks never crowd the ended ones out.
create function public.voice_late_jobs(p_ended_before timestamptz, p_max_attempts int, p_limit int)
returns table (meeting_id uuid, seq int, lines_seen int, started_at timestamptz, duration_ms int)
language sql stable security definer set search_path = ''
as $$
  select j.meeting_id, j.seq, j.lines_seen, c.started_at, c.duration_ms::int
  from public.audio_voice_jobs j
  join public.meeting_audio_chunks c on c.meeting_id = j.meeting_id and c.seq = j.seq
  join public.meetings m on m.id = j.meeting_id
  where j.status = 'done'
    and j.final_at is null
    and j.lines_seen is not null
    and j.final_attempts < p_max_attempts
    and (j.leased_until is null or j.leased_until < now())
    and m.ended_at is not null and m.ended_at < p_ended_before
  order by m.ended_at, j.seq
  limit least(greatest(p_limit, 1), 500);
$$;
revoke all on function public.voice_late_jobs(timestamptz, int, int) from public, anon, authenticated;
grant execute on function public.voice_late_jobs(timestamptz, int, int) to service_role;

-- Jobs that have had their tries, swept by the cron in one statement (the picking functions above
-- already skip them; this gives them a final state). A first run: 'failed'. The after-meeting
-- pass: keeps its result, final_at set. Never one still leased. Returns how many.
create function public.voice_give_up_jobs(p_max_attempts int)
returns int
language sql volatile security definer set search_path = ''
as $$
  with q as (
    update public.audio_voice_jobs j
    set status = 'failed', leased_until = null, updated_at = now()
    where j.status = 'queued' and j.attempts >= p_max_attempts
      and (j.leased_until is null or j.leased_until < now())
    returning 1
  ), d as (
    update public.audio_voice_jobs j
    set final_at = now(), leased_until = null, updated_at = now()
    where j.status = 'done' and j.final_at is null and j.final_attempts >= p_max_attempts
      and (j.leased_until is null or j.leased_until < now())
    returning 1
  )
  select ((select count(*) from q) + (select count(*) from d))::int;
$$;
revoke all on function public.voice_give_up_jobs(int) from public, anon, authenticated;
grant execute on function public.voice_give_up_jobs(int) to service_role;
