-- The Cards page answers within the time limit on large collections.
--
-- browse_cards ran as the caller, so row security re-proved ownership for
-- every card (cards -> generation_jobs -> sources -> projects, each with its
-- own policy subquery) and for every review row under it. It also carried each
-- card's full text and review totals through the sort, though a page shows 50.
-- On the staging test account after an AnKing import (about 32,000 cards), a
-- page of the whole collection took over 8 s and was cancelled ("canceling
-- statement due to statement timeout"), so the Cards list and Select all
-- failed; without row security the same call took 0.8 s.
--
-- Now, as in 20261211120000_study_counts_without_row_security.sql:
-- - browse_cards and browse_card_tags run as their owner and check once, up
--   front, what row security checked per row: the caller is p_user_id (the
--   policies on projects and card_reviews are owner-only). Anyone else gets
--   nothing. The service role and direct database connections (no JWT), which
--   row security never limited, get what they got.
-- - browse_cards sorts and counts narrow rows, then reads the full card only
--   for the page it returns. Review totals come from one grouped pass over the
--   user's card_reviews instead of a lookup per card.
-- - browse_cards takes p_state ('active' | 'suspended'), so the app no longer
--   walks the whole collection a chunk at a time to filter by state.
-- - browse_card_targets is new: for "Select all" on the Cards page, every
--   matching card's id, how many are suspended, and their most used tags, in
--   one row (through browse_card_scope, which clients can't call).
--
-- browse_cards keeps its earlier arguments and results (p_state defaults to
-- null), so builds from before this migration keep working.
--
-- Staging check (31,968 cards): the old and new browse_cards returned the same
-- rows in the same order for every sort, deck/tag/search filters and offset
-- 20,000. Signed in as that user, a page took 262 ms (deck order), 416 ms
-- (A-Z), 201 ms (due) and 367 ms at offset 30,000, all over 8 s before;
-- suspended-only 133 ms; browse_card_targets for every card 356 ms. Asking for
-- another user's cards returns nothing; anon and direct calls to
-- browse_card_scope are refused.

drop function if exists public.browse_cards(uuid, uuid, text, text, integer, integer, text);

create function public.browse_cards(
  p_user_id uuid,
  p_deck_id uuid default null,
  p_tag text default null,
  p_search text default null,
  p_limit integer default 50,
  p_offset integer default 0,
  p_sort text default 'deck',
  p_state text default null
)
returns table (
  id uuid,
  deck_id uuid,
  deck_name text,
  type text,
  front text,
  back text,
  cloze_text text,
  extra text,
  tags text[],
  sort_order integer,
  user_edited boolean,
  suspended boolean,
  source_ref text,
  source_quote text,
  occlusion_data jsonb,
  total_count bigint
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with reviews as (
    select
      cr.card_id,
      bool_or(cr.suspended) as suspended,
      min(cr.due) filter (where cr.state <> 0) as due,
      sum(cr.lapses) as lapses,
      max(cr.difficulty) filter (where cr.state <> 0) as difficulty
    from public.card_reviews cr
    where cr.user_id = p_user_id
    group by cr.card_id
  ),
  scoped as (
    select
      c.id,
      p.id as deck_id,
      coalesce(p.deck_name, p.name) as deck_name,
      c.sort_order,
      c.created_at as sort_created,
      case when p_sort = 'alpha' then lower(
        case
          when q.text like '{{c%::%' then substr(q.text, strpos(q.text, '::') + 2)
          else q.text
        end
      ) end as sort_text,
      r.due as sort_due,
      r.lapses as sort_lapses,
      r.difficulty as sort_difficulty,
      coalesce(r.suspended, false) as suspended
    from public.projects p
    inner join public.sources s on s.project_id = p.id
    inner join public.generation_jobs gj on gj.source_id = s.id
    inner join public.cards c on c.job_id = gj.id
    cross join lateral (
      select btrim(coalesce(nullif(c.cloze_text, ''), c.front, '')) as text
    ) q
    left join reviews r on r.card_id = c.id
    where p.user_id = p_user_id
      -- Who may ask: the signed-in user, for themself; the service role (app
      -- tokens); or a direct database connection, which has no JWT at all.
      and (
        (select coalesce(auth.role(), 'service_role')) = 'service_role'
        or (select auth.uid()) = p_user_id
      )
      and (p_deck_id is null or p.id = p_deck_id)
      and (p_tag is null or p_tag = any(c.tags))
      and (p_state is null or coalesce(r.suspended, false) = (p_state = 'suspended'))
      and (
        p_search is null
        or btrim(p_search) = ''
        or coalesce(c.front, '') ilike '%' || p_search || '%'
        or coalesce(c.back, '') ilike '%' || p_search || '%'
        or coalesce(c.cloze_text, '') ilike '%' || p_search || '%'
        or coalesce(c.extra, '') ilike '%' || p_search || '%'
      )
  ),
  page as (
    select scoped.*, count(*) over () as total_count
    from scoped
    order by
      case when p_sort = 'newest' then scoped.sort_created end desc nulls last,
      case when p_sort = 'oldest' then scoped.sort_created end asc nulls last,
      case when p_sort = 'alpha' then scoped.sort_text end asc nulls last,
      case when p_sort = 'due' then scoped.sort_due end asc nulls last,
      case when p_sort = 'lapses' then coalesce(scoped.sort_lapses, 0) end desc,
      case when p_sort = 'difficulty' then scoped.sort_difficulty end desc nulls last,
      scoped.deck_name,
      scoped.sort_order,
      scoped.id
    limit greatest(p_limit, 0)
    offset greatest(p_offset, 0)
  )
  select
    c.id,
    page.deck_id,
    page.deck_name,
    c.type,
    c.front,
    c.back,
    c.cloze_text,
    c.extra,
    c.tags,
    c.sort_order,
    c.user_edited,
    page.suspended,
    c.source_ref,
    c.source_quote,
    c.occlusion_data,
    page.total_count
  from page
  inner join public.cards c on c.id = page.id
  order by
    case when p_sort = 'newest' then page.sort_created end desc nulls last,
    case when p_sort = 'oldest' then page.sort_created end asc nulls last,
    case when p_sort = 'alpha' then page.sort_text end asc nulls last,
    case when p_sort = 'due' then page.sort_due end asc nulls last,
    case when p_sort = 'lapses' then coalesce(page.sort_lapses, 0) end desc,
    case when p_sort = 'difficulty' then page.sort_difficulty end desc nulls last,
    page.deck_name,
    page.sort_order,
    page.id;
$$;

-- Every card the Cards page's filters match, narrow: for "Select all" and the
-- bulk actions it leads to. Not callable by clients; browse_card_targets
-- reads it as its owner, and it checks the caller itself.
create or replace function public.browse_card_scope(
  p_user_id uuid,
  p_deck_id uuid,
  p_tag text,
  p_search text,
  p_state text
)
returns table (id uuid, deck_name text, sort_order integer, suspended boolean, tags text[])
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with suspended_cards as (
    select cr.card_id
    from public.card_reviews cr
    where cr.user_id = p_user_id and cr.suspended
    group by cr.card_id
  )
  select c.id, coalesce(p.deck_name, p.name), c.sort_order, (sc.card_id is not null), c.tags
  from public.projects p
  inner join public.sources s on s.project_id = p.id
  inner join public.generation_jobs gj on gj.source_id = s.id
  inner join public.cards c on c.job_id = gj.id
  left join suspended_cards sc on sc.card_id = c.id
  where p.user_id = p_user_id
    and (
      (select coalesce(auth.role(), 'service_role')) = 'service_role'
      or (select auth.uid()) = p_user_id
    )
    and (p_deck_id is null or p.id = p_deck_id)
    and (p_tag is null or p_tag = any(c.tags))
    and (p_state is null or (sc.card_id is not null) = (p_state = 'suspended'))
    and (
      p_search is null
      or btrim(p_search) = ''
      or coalesce(c.front, '') ilike '%' || p_search || '%'
      or coalesce(c.back, '') ilike '%' || p_search || '%'
      or coalesce(c.cloze_text, '') ilike '%' || p_search || '%'
      or coalesce(c.extra, '') ilike '%' || p_search || '%'
    );
$$;

-- "Select all": in one row, the ids of the matching cards in deck order (at
-- most p_limit), how many of those are suspended, how many cards match in
-- all, and their most used tags (at most p_tag_limit, for the remove-tag
-- menu; an AnKing deck alone has tens of thousands). One row, because the API
-- returns at most 1,000 rows per call; ids only, because with each card's
-- tags 20,000 AnKing cards came to 27 MB, past what one response can carry.
create or replace function public.browse_card_targets(
  p_user_id uuid,
  p_deck_id uuid default null,
  p_tag text default null,
  p_search text default null,
  p_state text default null,
  p_limit integer default 50000,
  p_tag_limit integer default 300
)
returns table (ids uuid[], suspended integer, total integer, tags text[])
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with scope as (
    select s.*, row_number() over (order by s.deck_name, s.sort_order, s.id) as rn
    from public.browse_card_scope(p_user_id, p_deck_id, p_tag, p_search, p_state) s
  ),
  picked as (
    select * from scope where rn <= greatest(p_limit, 0)
  ),
  tag_counts as (
    select t.tag, count(*) as cards
    from picked cross join lateral unnest(picked.tags) as t(tag)
    group by t.tag
    order by count(*) desc, t.tag
    limit greatest(p_tag_limit, 0)
  )
  select
    coalesce((select array_agg(picked.id order by picked.rn) from picked), '{}'),
    (select count(*) from picked where picked.suspended)::integer,
    (select count(*) from scope)::integer,
    coalesce((select array_agg(tag_counts.tag order by tag_counts.cards desc, tag_counts.tag) from tag_counts), '{}');
$$;

create or replace function public.browse_card_tags(p_user_id uuid, p_deck_id uuid default null)
returns table (tag text)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select distinct t.tag
  from public.projects p
  inner join public.sources s on s.project_id = p.id
  inner join public.generation_jobs gj on gj.source_id = s.id
  inner join public.cards c on c.job_id = gj.id
  cross join lateral unnest(c.tags) as t(tag)
  where p.user_id = p_user_id
    and (
      (select coalesce(auth.role(), 'service_role')) = 'service_role'
      or (select auth.uid()) = p_user_id
    )
    and (p_deck_id is null or p.id = p_deck_id)
  order by t.tag;
$$;

revoke all on function public.browse_cards(uuid, uuid, text, text, integer, integer, text, text) from public, anon;
revoke all on function public.browse_card_scope(uuid, uuid, text, text, text) from public, anon, authenticated;
revoke all on function public.browse_card_targets(uuid, uuid, text, text, text, integer, integer) from public, anon;
revoke all on function public.browse_card_tags(uuid, uuid) from public, anon;
grant execute on function public.browse_cards(uuid, uuid, text, text, integer, integer, text, text) to authenticated, service_role;
grant execute on function public.browse_card_targets(uuid, uuid, text, text, text, integer, integer) to authenticated, service_role;
grant execute on function public.browse_card_tags(uuid, uuid) to authenticated, service_role;
