-- Deck summaries count new cards the way the study queue does, and report
-- suspended cards.
--
-- get_study_deck_summaries.new_card_count counted review rows with state 0,
-- one per cloze gap, suspended ones included, plus cards without rows. On an
-- imported AnKing deck (28,653 cards, 30,307 suspended rows) that came to more
-- than the deck holds, so the deck panel showed every card as "not started"
-- and its on-track count as 0. It feeds the daily queue too, which could offer
-- new cards from a deck whose remaining new cards are all suspended.
--
-- It now counts cards with count_new_study_cards' predicate, in the same pass
-- that already worked out new_cards_spaced with it, as joins and groupings. New suspended_card_count
-- and due_card_count (due_count is per cloze gap) let the panel split a deck
-- by card without suspended cards landing in "on track". Adding columns needs
-- drop + create; callers read columns by name, so builds from before this
-- migration keep working.
--
-- Like the count functions in 20261211120000_study_counts_without_row_security.sql,
-- it now runs as its owner and checks once, up front, what row security
-- checked per row: the caller is p_user_id and the sources are theirs (every
-- other table is read through those, or filtered by p_user_id, and their
-- policies are owner-only). Under row security this pass took 92 s on the
-- staging test account (a 28,653-card AnKing deck among 29 decks); the
-- function as it was took 2.8 s there.
--
-- Staging check, as a temporary copy called as the signed-in user: 1.2 s;
-- new_card_count equal to count_new_study_cards for all 29 decks;
-- new_cards_spaced, due and card counts unchanged; AnKing now 1,002 new,
-- 24,740 suspended, 2,694 due cards (was 31,239 "new"). Another user, or an
-- anonymous caller, gets no rows.

drop function if exists public.get_study_deck_summaries(uuid, timestamptz, timestamptz, uuid[]);

create function public.get_study_deck_summaries(
  p_user_id uuid,
  p_now timestamptz,
  p_start_of_day timestamptz,
  p_project_ids uuid[] default null
)
returns table (
  project_id uuid,
  card_count bigint,
  due_count bigint,
  new_card_count bigint,
  suspended_card_count bigint,
  due_card_count bigint,
  new_studied_today bigint,
  last_review timestamptz,
  learning_due_count bigint,
  review_due_count bigint,
  review_due_cards_spaced bigint,
  new_cards_spaced bigint,
  reviews_today bigint
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with user_projects as (
    select id from public.projects
    where user_id = p_user_id
      and (p_project_ids is null or id = any(p_project_ids))
      -- Who may ask: the signed-in user, for themself; the service role (app
      -- tokens); or a direct database connection, which has no JWT. Row
      -- security never limited the last two.
      and (
        (select coalesce(auth.role(), 'service_role')) = 'service_role'
        or (select auth.uid()) = p_user_id
      )
  ),
  deck_cards as (
    select s.project_id, c.id as card_id, c.type, c.cloze_text, c.occlusion_data
    from public.cards c
    inner join public.generation_jobs gj on gj.id = c.job_id
    inner join public.sources s on s.id = gj.source_id
    where s.project_id in (select id from user_projects)
      -- Row security showed a user only their own sources.
      and (
        (select coalesce(auth.role(), 'service_role')) = 'service_role'
        or s.user_id = p_user_id
      )
  ),
  card_counts as (
    select project_id, count(*)::bigint as card_count
    from deck_cards
    group by project_id
  ),
  -- (card, gap) pairs graded since the day began (undone grades don't count).
  studied_today as (
    select distinct rl.card_id, rl.cloze_ord
    from public.review_logs rl
    inner join deck_cards dc on dc.card_id = rl.card_id
    where rl.user_id = p_user_id
      and not rl.undone
      and rl.review >= p_start_of_day
  ),
  due_rows as (
    select dc.project_id, cr.card_id, cr.cloze_ord, cr.state
    from public.card_reviews cr
    inner join deck_cards dc on dc.card_id = cr.card_id
    where cr.user_id = p_user_id
      and cr.suspended = false
      and cr.state <> 0
      and cr.due <= p_now
  ),
  due_counts as (
    select
      dr.project_id,
      count(*)::bigint as due_count,
      -- The same in cards (a cloze card is due once per gap above), so the
      -- panel can split a deck by card: on track, due, new, suspended.
      count(distinct dr.card_id)::bigint as due_card_count,
      count(*) filter (where dr.state in (1, 3))::bigint as learning_due_count,
      count(*) filter (where dr.state = 2)::bigint as review_due_count,
      count(distinct dr.card_id) filter (
        where dr.state = 2
          and not exists (
            select 1 from studied_today st
            where st.card_id = dr.card_id and st.cloze_ord <> dr.cloze_ord
          )
      )::bigint as review_due_cards_spaced
    from due_rows dr
    group by dr.project_id
  ),
  -- Each card's standing, by the predicate count_new_study_cards uses
  -- (20261211120000_study_counts_without_row_security.sql; keep them the
  -- same): suspended as a whole when it has review rows and all of them are
  -- suspended, otherwise new while some gap was never studied or suspended.
  -- new_card_count used to count review rows with state 0 (a cloze card once
  -- per gap) and included suspended ones, so an imported deck could report
  -- more new cards than it holds. Everything here is a join or a grouping,
  -- not a per-card subquery: with row security on, per-card probes took 12 s
  -- on a 28,653-card deck.
  review_flags as (
    select
      cr.card_id,
      bool_or(cr.suspended) as any_suspended,
      bool_or(not cr.suspended) as any_unsuspended
    from public.card_reviews cr
    inner join deck_cards dc on dc.card_id = cr.card_id
    where cr.user_id = p_user_id
    group by cr.card_id
  ),
  -- Gaps no longer new: studied at least once, or suspended.
  closed_gaps as (
    select cr.card_id, cr.cloze_ord
    from public.card_reviews cr
    inner join deck_cards dc on dc.card_id = cr.card_id
    where cr.user_id = p_user_id
      and (cr.suspended or cr.state <> 0)
  ),
  -- Cards with a study gap that is still new.
  open_gap_cards as (
    select distinct dc.card_id
    from deck_cards dc
    cross join lateral (
      select n::smallint as ord
      from generate_series(1, 9) as n
      where dc.type = 'cloze'
        and strpos(lower(coalesce(dc.cloze_text, '')), '{{c' || n || '::') > 0
      union all
      select io.ord from (
        select distinct least(greatest(
          case when jsonb_typeof(r.rect->'ord') = 'number'
            then floor((r.rect->>'ord')::numeric)::int
            else 1
          end, 1), 9)::smallint as ord
        from jsonb_array_elements(
          case when dc.type = 'image-occlusion'
            and jsonb_typeof(dc.occlusion_data->'rects') = 'array'
            then dc.occlusion_data->'rects'
            else '[]'::jsonb
          end
        ) as r(rect)
        where jsonb_typeof(r.rect) = 'object'
          and r.rect->'enabled' is distinct from 'false'::jsonb
      ) io
      union all
      select 0::smallint
      where dc.type <> 'cloze'
        and not exists (
          select 1
          from jsonb_array_elements(
            case when dc.type = 'image-occlusion'
              and jsonb_typeof(dc.occlusion_data->'rects') = 'array'
              then dc.occlusion_data->'rects'
              else '[]'::jsonb
            end
          ) as r(rect)
          where jsonb_typeof(r.rect) = 'object'
            and r.rect->'enabled' is distinct from 'false'::jsonb
        )
    ) o
    left join closed_gaps cg on cg.card_id = dc.card_id and cg.cloze_ord = o.ord
    where cg.card_id is null
  ),
  card_flags as (
    select
      dc.project_id,
      coalesce(rf.any_suspended and not rf.any_unsuspended, false) as fully_suspended,
      og.card_id is not null as has_open_gap,
      st.card_id is not null as studied_today,
      dr.card_id is not null as review_due
    from deck_cards dc
    left join review_flags rf on rf.card_id = dc.card_id
    left join open_gap_cards og on og.card_id = dc.card_id
    left join (select distinct card_id from studied_today) st on st.card_id = dc.card_id
    left join (select distinct card_id from due_rows where state = 2) dr on dr.card_id = dc.card_id
  ),
  new_cards as (
    select
      cf.project_id,
      count(*) filter (where cf.has_open_gap and not cf.fully_suspended)::bigint as new_card_count,
      count(*) filter (where cf.fully_suspended)::bigint as suspended_card_count,
      -- New cards less those spacing holds back today.
      count(*) filter (
        where cf.has_open_gap and not cf.fully_suspended
          and not cf.studied_today and not cf.review_due
      )::bigint as new_cards_spaced
    from card_flags cf
    group by cf.project_id
  ),
  logs_today as (
    select
      dc.project_id,
      count(*) filter (where rl.state = 0)::bigint as new_studied_today,
      count(*) filter (where rl.state = 2)::bigint as reviews_today
    from public.review_logs rl
    inner join deck_cards dc on dc.card_id = rl.card_id
    where rl.user_id = p_user_id
      and not rl.undone
      and rl.review >= p_start_of_day
    group by dc.project_id
  ),
  last_reviews as (
    select dc.project_id, max(rl.review) as last_review
    from public.review_logs rl
    inner join deck_cards dc on dc.card_id = rl.card_id
    where rl.user_id = p_user_id
      and not rl.undone
    group by dc.project_id
  )
  select
    up.id as project_id,
    coalesce(cc.card_count, 0) as card_count,
    coalesce(du.due_count, 0) as due_count,
    coalesce(nc.new_card_count, 0) as new_card_count,
    coalesce(nc.suspended_card_count, 0) as suspended_card_count,
    coalesce(du.due_card_count, 0) as due_card_count,
    coalesce(lt.new_studied_today, 0) as new_studied_today,
    lr.last_review,
    coalesce(du.learning_due_count, 0) as learning_due_count,
    coalesce(du.review_due_count, 0) as review_due_count,
    coalesce(du.review_due_cards_spaced, 0) as review_due_cards_spaced,
    coalesce(nc.new_cards_spaced, 0) as new_cards_spaced,
    coalesce(lt.reviews_today, 0) as reviews_today
  from user_projects up
  inner join card_counts cc on cc.project_id = up.id
  left join due_counts du on du.project_id = up.id
  left join new_cards nc on nc.project_id = up.id
  left join logs_today lt on lt.project_id = up.id
  left join last_reviews lr on lr.project_id = up.id;
$$;

revoke all on function public.get_study_deck_summaries(uuid, timestamptz, timestamptz, uuid[])
  from public, anon;
grant execute on function public.get_study_deck_summaries(uuid, timestamptz, timestamptz, uuid[])
  to authenticated, service_role;
