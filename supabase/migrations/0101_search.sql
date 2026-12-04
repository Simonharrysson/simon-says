-- Sök och Fråga på Hem (2026-12-04): find and ask across the user's own meetings in the app, not
-- only through Claude/MCP. Postgres full-text search; strictly additive (indexes and functions,
-- no column, no table, nothing existing changes).
--
-- * Indexes: GIN expression indexes on the text people search (meetings.title, note_items.text,
--   segments.text, history_items.text). Expression indexes, not stored tsvector columns: the
--   tables are read with select * (pages, mcp_meetings, mcp_note_items) and a tsvector would ride
--   along in every payload. The vectors use the 'simple' config (every word as written: names,
--   English, numbers, no stopwords removed); the query side uses the Swedish stemmer (and the
--   English one for stopwords) to turn each word into prefix lexemes: "budgeten" finds "budget",
--   "budgeterad"; "möten" finds "möte", "mötet". No extension: unaccent is not immutable and would
--   fold å/ä/ö (a different letter in Swedish); pg_trgm is not needed at this size.
--
-- * search_term_queries(): one tsquery per word (sanitised again here: never raw tsquery text
--   from a caller). Rows match any word; Sök (p_all) keeps only meetings whose readable rows
--   together hold every word, Fråga ranks any.
--
-- * search_meetings(): as the signed-in user (auth.uid(), nothing when null), the hits in what the
--   user may read, grouped per meeting, newest and best first. It restates no rule; it asks the
--   ones the app and MCP already ask:
--   - a meeting: foretag_can_see (the meetings_select rule: föreningar, the Företag tree, Privat
--     möte, a Privat space is its owner's only), finished and not a Testmöte. Guests (0067) are
--     not searched (members only, as MCP);
--   - a note row: the app's visible() (lib/home/tasks.ts): never deleted by a human, never an
--     info cell, never under an old meeting's stored Må-runda item (agenda_roles 'checkin');
--   - a Privat recording's summary (private_summaries, is_meeting_member = the same rule);
--   - a transcript line: transcript_visible (0069: a member of an org that shares its transcript)
--     or the user's own Privat space (its owner is its only member), a line the notes engine was sent (tick_no), never inside an old
--     meeting's Må-runda window (the wider of 0069's rule and lib/meetings/legacy-checkin.ts);
--   - an imported protocol: history_can_read (0082's audience), never a line under a Må-runda
--     label (isCheckinLabel).
--   Each hit carries a short ts_headline with private-use markers (U+E000 … U+E001), never HTML:
--   the app splits them into <mark> nodes.
--
-- * mcp_search_meetings(): the same for an explicit user, service role only (mcp_act_as, 0060).

create index meetings_title_fts_idx on public.meetings using gin (to_tsvector('simple', coalesce(title, '')));
create index note_items_text_fts_idx on public.note_items using gin (to_tsvector('simple', text));
create index segments_text_fts_idx on public.segments using gin (to_tsvector('simple', text));
create index history_items_text_fts_idx on public.history_items using gin (to_tsvector('simple', text));

-- ---------------------------------------------------------------------------------------------
-- The query: one tsquery per word. At most 8 words of 2–40 characters. A word that is a Swedish
-- or English stopword ("vad", "om", "the") is left out while other words remain (a search for
-- only "under" still searches for it). Each word matches as written and by its Swedish stem, as
-- a prefix from 3 characters on. Empty when nothing is left.
create function public.search_term_queries(p_terms text[])
returns tsquery[]
language plpgsql stable set search_path = ''
as $$
declare
  v_words tsquery[] := '{}';
  v_stops tsquery[] := '{}';
  v_t text;
  v_s text;
  v_part tsquery;
  v_n int := 0;
begin
  foreach v_t in array coalesce(p_terms, '{}'::text[]) loop
    -- Never tsquery syntax: quotes, operators, weights, spaces and punctuation go.
    v_t := lower(regexp_replace(coalesce(v_t, ''), '[[:space:][:punct:]|&!<>():*''\\]', '', 'g'));
    continue when char_length(v_t) < 2 or char_length(v_t) > 40;
    v_n := v_n + 1;
    exit when v_n > 8;
    if char_length(v_t) >= 3 then
      v_part := to_tsquery('simple', quote_literal(v_t) || ':*');
      v_s := (ts_lexize('swedish_stem', v_t))[1];
      if char_length(v_s) >= 3 and v_s <> v_t then
        v_part := v_part || to_tsquery('simple', quote_literal(v_s) || ':*');
      end if;
    else
      v_part := to_tsquery('simple', quote_literal(v_t));
    end if;
    if coalesce(cardinality(ts_lexize('swedish_stem', v_t)), 0) = 0
      or coalesce(cardinality(ts_lexize('english_stem', v_t)), 0) = 0 then
      v_stops := array_append(v_stops, v_part);
    else
      v_words := array_append(v_words, v_part);
    end if;
  end loop;
  return case when cardinality(v_words) > 0 then v_words else v_stops end;
end;
$$;
revoke all on function public.search_term_queries(text[]) from public, anon, authenticated;
grant execute on function public.search_term_queries(text[]) to service_role;

-- An old meeting's stored Må-runda window hides a line starting at p_ms (lib/meetings/legacy-
-- checkin.ts legacyCheckinSpan, and 0069's startMs/endMs rule: the wider of the two).
create function public.search_in_checkin(p_window jsonb, p_ms bigint)
returns boolean
language sql immutable set search_path = ''
as $$
  select case
    when p_window is null or jsonb_typeof(p_window) <> 'object' then false
    -- A known start: hidden up to its end, or to the end of the meeting without one (0069).
    when jsonb_typeof(p_window -> 'startMs') = 'number' then
      p_ms >= (p_window ->> 'startMs')::numeric
      and (jsonb_typeof(p_window -> 'endMs') is distinct from 'number' or p_ms < (p_window ->> 'endMs')::numeric)
    -- Closed without a start: v1 hid nothing.
    when p_window -> 'closed' = 'true'::jsonb then false
    -- Still searching for its start: the whole span v1 could have masked (50 minutes).
    else p_ms < 3000000
  end;
$$;
revoke all on function public.search_in_checkin(jsonb, bigint) from public, anon, authenticated;
grant execute on function public.search_in_checkin(jsonb, bigint) to service_role;

-- A line of an imported protocol under a Må-runda label (lib/meetings/legacy-checkin.ts CHECKIN_WORDS).
create function public.search_checkin_label(p_topic text)
returns boolean
language sql immutable set search_path = ''
as $$
  select p_topic is not null and lower(p_topic) like any (array['%må-runda%', '%måsrunda%', '%incheckning%', '%check-in%', '%hur mår%']);
$$;
revoke all on function public.search_checkin_label(text) from public, anon, authenticated;
grant execute on function public.search_checkin_label(text) to service_role;

-- ---------------------------------------------------------------------------------------------
-- The search, as the signed-in user. One row per meeting (kind 'meeting') or imported protocol
-- (kind 'import'), best first; `hits`: at most 3 of its best lines,
-- [{ source: title|decision|task|note|summary|transcript|import, text, item_id, at_ms, who, rank }].
create function public.search_meetings(p_terms text[], p_all boolean default true, p_limit int default 20)
returns table (
  kind text,
  id uuid,
  org_id uuid,
  org_name text,
  org_kind text,
  context_id uuid,
  context_name text,
  title text,
  started_at timestamptz,
  score real,
  hits jsonb
)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid uuid := auth.uid();
  v_parts tsquery[];
  v_part tsquery;
  v_q tsquery;
  v_all boolean := coalesce(p_all, true);
  v_limit int := least(greatest(coalesce(p_limit, 20), 1), 50);
  v_marks text := 'StartSel=' || chr(57344) || ', StopSel=' || chr(57345);
  -- A short line whole (never an amount or a name cut off its ends); a long one as a fragment.
  v_whole text := v_marks || ', HighlightAll=true';
  v_frag text := v_marks || ', MaxWords=30, MinWords=12, ShortWord=0, MaxFragments=1';
begin
  if v_uid is null then
    return;
  end if;
  v_parts := public.search_term_queries(p_terms);
  if coalesce(cardinality(v_parts), 0) = 0 then
    return;
  end if;
  -- Rows match any word; Sök then keeps the meetings whose visible rows hold every word.
  foreach v_part in array v_parts loop
    v_q := case when v_q is null then v_part else v_q || v_part end;
  end loop;

  return query
  with
  raw as (
    -- The title (or a Privat recording's context name when it has none).
    select mt.id as mid, null::uuid as pid, 'title'::text as source, mt.title as body, null::text as item_id, null::bigint as at_ms, null::text as who,
      ts_rank(to_tsvector('simple', coalesce(mt.title, '')), v_q)::float8 * 2 as rank
    from public.meetings mt
    where to_tsvector('simple', coalesce(mt.title, '')) @@ v_q
    union all
    select mt.id, null, 'title', c.name, null, null, null, ts_rank(to_tsvector('simple', c.name), v_q) * 2
    from public.contexts c join public.meetings mt on mt.context_id = c.id
    where mt.title is null and to_tsvector('simple', c.name) @@ v_q
    union all
    -- Note rows the app shows (visible()).
    select n.meeting_id, null,
      case n.section when 'decision' then 'decision' when 'action' then 'task' else 'note' end,
      n.text, n.id, n.said_at_ms, null, ts_rank(to_tsvector('simple', n.text), v_q) * 1.5
    from public.note_items n join public.meetings mt on mt.id = n.meeting_id
    where to_tsvector('simple', n.text) @@ v_q
      and not n.deleted_by_human
      and coalesce(n.anchor, '') not like 'info.%'
      and (n.anchor is null or (mt.agenda_roles ->> n.anchor) is distinct from 'checkin')
      and length(btrim(n.text)) > 0
    union all
    -- A Privat recording's summary, decisions and facts.
    select s.meeting_id, null, 'summary', x.body, null, null, null, ts_rank(to_tsvector('simple', x.body), v_q) * 1.2
    from public.private_summaries s
    cross join lateral (
      select concat_ws(' ', s.summary, array_to_string(s.decisions, ' '), array_to_string(s.facts, ' ')) as body
    ) x
    where to_tsvector('simple', x.body) @@ v_q
    union all
    -- Transcript lines (checked against transcript_visible below).
    select sg.meeting_id, null, 'transcript', sg.text, null, sg.start_ms, sm.display_name, ts_rank(to_tsvector('simple', sg.text), v_q)
    from public.segments sg
    join public.meetings mt on mt.id = sg.meeting_id
    left join public.speaker_map sm on sm.meeting_id = sg.meeting_id and sm.el_session_id = sg.el_session_id and sm.speaker_label = sg.speaker
    where to_tsvector('simple', sg.text) @@ v_q
      and sg.tick_no is not null
      and not public.search_in_checkin(mt.checkin_window, sg.start_ms)
    union all
    -- Imported protocols: their lines and their subject.
    select null, hi.protocol_id, 'import', hi.text, null, null, null, ts_rank(to_tsvector('simple', hi.text), v_q)
    from public.history_items hi
    where to_tsvector('simple', hi.text) @@ v_q and not public.search_checkin_label(hi.topic)
    union all
    select null, hp.id, 'title', hp.subject, null, null, null, ts_rank(to_tsvector('simple', hp.subject), v_q) * 2
    from public.history_protocols hp
    where hp.subject is not null and to_tsvector('simple', hp.subject) @@ v_q
  ),
  -- The meetings among the hits the user may see; the transcript only where it may be read.
  seen as (
    select mt.id, mt.org_id, mt.context_id, mt.title, mt.started_at,
      -- A shared org's transcript (0069), or the user's own Privat space (only its owner is a
      -- member, and foretag_can_see below has checked membership).
      (o.kind = 'privat' or public.transcript_visible(v_uid, mt.id)) as transcript
    from public.meetings mt
    join public.orgs o on o.id = mt.org_id
    where mt.id in (select r.mid from raw r where r.mid is not null)
      and mt.status = 'done' and not mt.is_test
      and public.foretag_can_see(v_uid, mt.id)
  ),
  protocols as (
    select hp.id, hp.org_id, hp.subject, hp.meeting_date
    from public.history_protocols hp
    where hp.id in (select r.pid from raw r where r.pid is not null)
      and public.history_can_read(hp.org_id, hp.audience, hp.imported_by)
  ),
  allowed as (
    select r.*, s.id as gid, 'meeting'::text as gkind
    from raw r join seen s on s.id = r.mid
    where r.source <> 'transcript' or s.transcript
    union all
    select r.*, p.id, 'import'
    from raw r join protocols p on p.id = r.pid
  ),
  -- Sök: every word somewhere in what this user may read of the meeting (never a hidden line).
  covered as (
    select a.* from allowed a
    where not v_all
      or not exists (
        select 1 from unnest(v_parts) as w(q)
        where not exists (select 1 from allowed b where b.gid = a.gid and to_tsvector('simple', b.body) @@ w.q)
      )
  ),
  ranked as (
    select c.*, row_number() over (partition by c.gid order by c.rank desc, c.at_ms nulls last) as rn
    from covered c
  ),
  groups as (
    select r.gid, r.gkind, max(r.rank) + 0.05::float8 * least(count(*), 10) as best
    from ranked r group by r.gid, r.gkind
  ),
  scored as (
    select g.gid, g.gkind,
      coalesce(s.org_id, p.org_id) as gorg,
      s.context_id as gctx,
      coalesce(s.title, p.subject) as gtitle,
      coalesce(s.started_at, p.meeting_date::timestamptz) as gat,
      -- Recency: today ×1.5, three months ago ×~1.0, a year ago ×~0.55.
      (g.best * (0.5 + exp(-greatest(extract(epoch from now() - coalesce(s.started_at, p.meeting_date::timestamptz))::float8, 0) / 86400.0 / 120.0)))::real as gscore
    from groups g
    left join seen s on g.gkind = 'meeting' and s.id = g.gid
    left join protocols p on g.gkind = 'import' and p.id = g.gid
    order by gscore desc, gat desc
    limit v_limit
  )
  select sc.gkind, sc.gid, sc.gorg, o.name, o.kind, sc.gctx, c.name, sc.gtitle, sc.gat, sc.gscore,
    (
      select coalesce(jsonb_agg(jsonb_build_object(
          'source', r.source,
          'text', ts_headline('simple', left(r.body, 4000), v_q, case when char_length(r.body) <= 300 then v_whole else v_frag end),
          'item_id', r.item_id,
          'at_ms', r.at_ms,
          'who', r.who,
          'rank', round(r.rank::numeric, 4)
        ) order by r.rank desc), '[]'::jsonb)
      from ranked r where r.gid = sc.gid and r.rn <= 3
    )
  from scored sc
  join public.orgs o on o.id = sc.gorg
  left join public.contexts c on c.id = sc.gctx
  order by sc.gscore desc, sc.gat desc;
end;
$$;
revoke all on function public.search_meetings(text[], boolean, int) from public, anon;
grant execute on function public.search_meetings(text[], boolean, int) to authenticated, service_role;

-- The same for MCP: an explicit user (the token's), service role only.
create function public.mcp_search_meetings(p_user uuid, p_terms text[], p_all boolean, p_limit int)
returns table (
  kind text,
  id uuid,
  org_id uuid,
  org_name text,
  org_kind text,
  context_id uuid,
  context_name text,
  title text,
  started_at timestamptz,
  score real,
  hits jsonb
)
language plpgsql volatile security definer set search_path = ''
as $$
begin
  perform public.mcp_act_as(p_user);
  return query select * from public.search_meetings(p_terms, p_all, p_limit);
end;
$$;
revoke all on function public.mcp_search_meetings(uuid, text[], boolean, int) from public, anon, authenticated;
grant execute on function public.mcp_search_meetings(uuid, text[], boolean, int) to service_role;

-- A search hit on a transcript line opens the meeting there (the "Visa var det sades" sheet): the
-- line starting at p_ms with p_context (0–10) lines around it, under 0069's rule exactly
-- (transcript_visible; the same lines as transcript_moment_lines: sent to the notes engine, never
-- in a Må-runda window). Nothing when p_user may not read the transcript or no line starts there.
-- Service role only (the app's server action passes the signed-in user's id).
create function public.transcript_lines_at(p_user uuid, p_meeting_id uuid, p_ms bigint, p_context int)
returns table (
  item_id text, el_session_id text, segment_index int, run_index int,
  speaker text, text text, start_ms bigint, is_source boolean
)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_ctx int := least(greatest(coalesce(p_context, 0), 0), 10);
  v_window jsonb;
begin
  if p_ms is null or not public.transcript_visible(p_user, p_meeting_id) then
    return;
  end if;
  select mt.checkin_window into v_window from public.meetings mt where mt.id = p_meeting_id;
  return query
  with segs as (
    select s.el_session_id, s.segment_index, s.run_index, s.speaker, s.text, s.start_ms,
      row_number() over (order by s.start_ms, es.started_at, s.el_session_id, s.segment_index, s.run_index) as rn
    from public.segments s
    join public.el_sessions es on es.id = s.el_session_id
    where s.meeting_id = p_meeting_id
      and s.tick_no is not null
      and not public.search_in_checkin(v_window, s.start_ms)
  ),
  target as (select min(sg.rn) as rn from segs sg where sg.start_ms = p_ms)
  select 'at:' || p_ms, sg.el_session_id, sg.segment_index, sg.run_index, sg.speaker, sg.text, sg.start_ms, sg.start_ms = p_ms
  from segs sg, target t
  where t.rn is not null and sg.rn between t.rn - v_ctx and t.rn + v_ctx
  order by sg.rn;
end;
$$;
revoke all on function public.transcript_lines_at(uuid, uuid, bigint, int) from public, anon, authenticated;
grant execute on function public.transcript_lines_at(uuid, uuid, bigint, int) to service_role;
