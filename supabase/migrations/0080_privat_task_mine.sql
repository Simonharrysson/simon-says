-- Privat tasks: "mine" is decided once, when the summary is saved (bug 2026-11-30: a förening
-- meeting recorded in Privat put every general "vi borde…" task on the recorder's Mina uppgifter,
-- because a task without an owner counted as the recorder's).
--
-- * context_tasks.mine: the task's owner is the user who recorded (named as them, or "jag" said by
--   them). Only these reach Mina uppgifter, the per-context open count and the e-mail's "Mina
--   uppgifter". Unowned tasks and tasks owned by others stay on the recording's page ("Uppgifter
--   från mötet"). Default false: existing rows are not the user's until a summary says so (the
--   only ownerless rows in prod are the four from the reported recording).
-- * save_private_summary(): the same signature; each task may carry "mine": true.
-- * mcp_context_tasks(): returns `mine` too (the MCP's "my tasks" reads it like /hem). Its return
--   type changes, so it is dropped and re-created with the same grants.
-- Strictly additive: the old app ignores the new column.

alter table public.context_tasks add column mine boolean not null default false;

create or replace function public.save_private_summary(
  p_meeting_id uuid,
  p_summary jsonb,
  p_tasks jsonb,
  p_done_task_ids uuid[]
)
returns boolean
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_context uuid;
  v_inserted int;
begin
  select mt.context_id into v_context from public.meetings mt where mt.id = p_meeting_id;
  if v_context is null then
    raise exception 'privat summary: the meeting has no context' using errcode = '22023';
  end if;
  insert into public.private_summaries (
    meeting_id, context_id, summary, decisions, facts, questions, people, topics, since_last, previous_meeting_id, locale
  )
  values (
    p_meeting_id, v_context, p_summary->>'summary',
    coalesce(array(select jsonb_array_elements_text(p_summary->'decisions')), '{}'),
    coalesce(array(select jsonb_array_elements_text(p_summary->'facts')), '{}'),
    coalesce(array(select jsonb_array_elements_text(p_summary->'questions')), '{}'),
    coalesce(array(select jsonb_array_elements_text(p_summary->'people')), '{}'),
    coalesce(array(select jsonb_array_elements_text(p_summary->'topics')), '{}'),
    coalesce(p_summary->'since_last', '[]'::jsonb),
    nullif(p_summary->>'previous_meeting_id', '')::uuid,
    coalesce(p_summary->>'locale', 'sv')
  )
  on conflict (meeting_id) do nothing;
  get diagnostics v_inserted = row_count;
  if v_inserted = 0 then
    return false;
  end if;
  insert into public.context_tasks (context_id, meeting_id, text, owner, position, mine)
  select v_context, p_meeting_id, btrim(e.value->>'text'), nullif(btrim(coalesce(e.value->>'owner', '')), ''), e.ord::int - 1,
    coalesce(e.value->'mine' = 'true'::jsonb, false)
  from jsonb_array_elements(coalesce(p_tasks, '[]'::jsonb)) with ordinality as e(value, ord)
  where length(btrim(coalesce(e.value->>'text', ''))) between 1 and 500;
  update public.context_tasks ct
  set done = true, done_at = now(), done_meeting_id = p_meeting_id
  where ct.id = any(coalesce(p_done_task_ids, '{}'::uuid[])) and ct.context_id = v_context and not ct.done;
  return true;
end;
$$;
revoke all on function public.save_private_summary(uuid, jsonb, jsonb, uuid[]) from public, anon, authenticated;
grant execute on function public.save_private_summary(uuid, jsonb, jsonb, uuid[]) to service_role;

drop function public.mcp_context_tasks(uuid, uuid[]);
create function public.mcp_context_tasks(p_user uuid, p_context_ids uuid[])
returns table (id uuid, context_id uuid, meeting_id uuid, text text, owner text, done boolean, done_at timestamptz, created_at timestamptz, "position" int, mine boolean)
language plpgsql volatile security definer set search_path = ''
as $$
begin
  perform public.mcp_act_as(p_user);
  return query
    select t.id, t.context_id, t.meeting_id, t.text, t.owner, t.done, t.done_at, t.created_at, t.position, t.mine from public.context_tasks t
    where t.context_id = any(p_context_ids) and public.is_context_member(t.context_id);
end;
$$;
revoke all on function public.mcp_context_tasks(uuid, uuid[]) from public, anon, authenticated;
grant execute on function public.mcp_context_tasks(uuid, uuid[]) to service_role;
