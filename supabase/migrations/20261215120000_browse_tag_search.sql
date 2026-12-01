-- The Cards page's Tag filter works on collections with many thousands of tags.
--
-- The filter listed every tag from browse_card_tags in one dropdown. The API
-- returns at most 1,000 rows per call, so a collection with more tags saw only
-- the alphabetically first 1,000 (the staging test account, with an AnKing
-- deck, has 45,478), and the page cleared any chosen tag missing from that list.
--
-- browse_tag_options is new: the user's tags containing p_query (any case),
-- with how many cards carry each, at most p_limit (capped at 500). An exact
-- match comes first, then tags that start with the query, then the most used.
-- total_count says how many tags match in all, so the menu can say there are
-- more. It runs as its owner with the same up-front caller check as
-- browse_card_tags (20261212120000_browse_cards_large_collections.sql).
--
-- Nothing existing changes; browse_card_tags stays for builds from before this.

create or replace function public.browse_tag_options(
  p_user_id uuid,
  p_deck_id uuid default null,
  p_query text default null,
  p_limit integer default 200
)
returns table (tag text, cards bigint, total_count bigint)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with query as (
    select nullif(lower(btrim(coalesce(p_query, ''))), '') as q
  ),
  counted as (
    select t.tag, count(*) as cards
    from public.projects p
    inner join public.sources s on s.project_id = p.id
    inner join public.generation_jobs gj on gj.source_id = s.id
    inner join public.cards c on c.job_id = gj.id
    cross join lateral unnest(c.tags) as t(tag)
    cross join query
    where p.user_id = p_user_id
      and (
        (select coalesce(auth.role(), 'service_role')) = 'service_role'
        or (select auth.uid()) = p_user_id
      )
      and (p_deck_id is null or p.id = p_deck_id)
      and (query.q is null or strpos(lower(t.tag), query.q) > 0)
    group by t.tag
  )
  select counted.tag, counted.cards, count(*) over () as total_count
  from counted
  cross join query
  order by
    (query.q is not null and lower(counted.tag) = query.q) desc,
    (query.q is not null and strpos(lower(counted.tag), query.q) = 1) desc,
    counted.cards desc,
    counted.tag
  limit least(greatest(p_limit, 0), 500);
$$;

revoke all on function public.browse_tag_options(uuid, uuid, text, integer) from public, anon;
grant execute on function public.browse_tag_options(uuid, uuid, text, integer) to authenticated, service_role;
