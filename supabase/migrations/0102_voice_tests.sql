-- Röster: "Testa" after an enrolment (Konto → "Din röst"). The user reads one more short sentence
-- and pyannote checks it against their own new voiceprint only. Strictly additive: one table that
-- counts tests (who and when, never audio or a result) and one service-role function that claims
-- a test, at most p_max per user in the last 24 h. Rows are kept two days (the limit looks at the last
-- 24 h), then removed by the claim itself.

create table public.voice_tests (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  at timestamptz not null default now()
);
create index voice_tests_user_idx on public.voice_tests (user_id, at);
alter table public.voice_tests enable row level security;
revoke all on table public.voice_tests from public, anon, authenticated, service_role;
grant select, insert, update, delete on table public.voice_tests to service_role;

-- True (and counted) when the user has had fewer than p_max tests in the last 24 hours.
create function public.claim_voice_test(p_user_id uuid, p_max int)
returns boolean
language plpgsql volatile security definer set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtext('voice_test:' || p_user_id::text));
  delete from public.voice_tests t where t.at < now() - interval '2 days';
  if (select count(*) from public.voice_tests t where t.user_id = p_user_id and t.at > now() - interval '1 day') >= p_max then
    return false;
  end if;
  insert into public.voice_tests (user_id) values (p_user_id);
  return true;
end;
$$;
revoke all on function public.claim_voice_test(uuid, int) from public, anon, authenticated;
grant execute on function public.claim_voice_test(uuid, int) to service_role;
