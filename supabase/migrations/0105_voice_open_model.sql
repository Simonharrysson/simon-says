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
--   The old ones stay as they were for an app from before this migration.
-- * audio_voice_jobs: lines_seen (how many lines a chunk had when scored) and final_at (scored
--   again after the meeting ended, for lines that came late). Both nullable.
-- * apply_voice_lines: a chunk's result. It replaces that chunk's turns, so a run can be repeated,
--   and only for people whose voiceprint is of this model. Service role only.
--
-- Strictly additive: a wider check, new nullable columns, new functions. Nothing is dropped or
-- rewritten; voice_usd and voice_alerts stay, unused from now on.

alter table public.voice_profiles drop constraint voice_profiles_model_check;
alter table public.voice_profiles add constraint voice_profiles_model_check check (model in ('precision-2', 'ecapa-voxceleb-1'));

alter table public.audio_voice_jobs add column lines_seen int check (lines_seen is null or lines_seen >= 0);
alter table public.audio_voice_jobs add column final_at timestamptz;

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

-- A chunk's scored lines: p_turns [{turn, user_id, start_at, end_at, confidence}]. Under the job's
-- row lock: the chunk's old turns go, the new ones (confidence ≥ 50, people with a voiceprint of
-- p_model) come in, and the job is 'done' with p_lines_seen (p_final: the after-meeting pass). False
-- when the chunk has no job (it went with its meeting) or the job was given up.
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
  delete from public.voice_turns t where t.meeting_id = p_meeting_id and t.seq = p_seq;
  insert into public.voice_turns (meeting_id, seq, turn, user_id, start_at, end_at, confidence)
  select p_meeting_id, p_seq, t.turn, t.user_id, t.start_at, t.end_at, t.confidence
  from jsonb_to_recordset(coalesce(p_turns, '[]'::jsonb)) as t(turn int, user_id uuid, start_at timestamptz, end_at timestamptz, confidence smallint)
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
