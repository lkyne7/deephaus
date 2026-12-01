-- Deck summaries, the study forecast and the study queue answer quickly on
-- very large decks.
--
-- Measured on staging on 2026-12-01 with a real AnKing import (28,653 cards,
-- 33,968 schedules, 20,487 review logs in one deck), signed in as its owner:
--   get_study_deck_summaries          4.5-5.7 s  (1.0 s without row security)
--   GET /api/decks/[id]/stats         7-8 s
--   GET /api/search                   7-8 s
--   GET /api/decks/[id]/simulate      22-26 s (34 pages of 1,000 schedules)
--
-- get_study_deck_summaries ran as the caller, so every cards, card_reviews
-- and review_logs row it read re-proved ownership through
-- cards -> generation_jobs -> sources -> projects, as the per-deck counts did
-- before 20261211120000. It now runs as its owner and checks once, up front,
-- what row security checked per row: the caller is p_user_id (it already
-- reads only that user's projects, schedules and logs) and owns the sources.
-- Anyone else gets nothing. The service role and direct database connections
-- (no JWT), which row security never limited, get what they got. The query
-- is otherwise unchanged. Same name, arguments and result.
--
-- get_deck_scheduled_reviews is new: the scheduled (not new, not suspended)
-- reviews of one deck as a single JSON array, for the forecast. The route
-- paged through every schedule of the deck with row security, 1,000 at a
-- time, and then dropped the new and suspended ones itself.
--
-- The "which cards are new" check (count_new_study_cards,
-- fetch_new_study_cards and new_cards_spaced in the summaries) read every
-- card's text, lower-casing it nine times, before asking whether the card was
-- suspended. It now asks that first and lower-cases the text once. Same
-- cards, same counts: on the AnKing deck 780 ms became 280 ms. The predicate
-- is still mirrored by packages/local-db/src/queries/study.ts.

create or replace function public.get_study_deck_summaries(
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
      -- tokens); or a direct database connection, which has no JWT at all.
      -- Row security never limited the last two.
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
      -- The sources policy is owner-only too.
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
  new_cards as (
    select dc.project_id, count(*)::bigint as new_card_count
    from deck_cards dc
    left join public.card_reviews cr on cr.card_id = dc.card_id and cr.user_id = p_user_id
    where cr.card_id is null or cr.state = 0
    group by dc.project_id
  ),
  -- Cards with a gap never studied, as count_new_study_cards finds them, less
  -- those spacing holds back today. Keep the gap predicate identical to
  -- count_new_study_cards (20261019120000_per_ordinal_new_study_cards.sql).
  new_spaced as (
    select dc.project_id, count(*)::bigint as new_cards_spaced
    from deck_cards dc
    where not exists (select 1 from studied_today st where st.card_id = dc.card_id)
      and not exists (
        select 1 from due_rows dr where dr.card_id = dc.card_id and dr.state = 2
      )
      -- In this order on purpose, as in count_new_study_cards: CASE stops at a
      -- card whose schedules are all suspended before reading its text.
      and case when (
        exists (
          select 1 from public.card_reviews cr
          where cr.card_id = dc.card_id and cr.user_id = p_user_id and cr.suspended
        )
        and not exists (
          select 1 from public.card_reviews cr
          where cr.card_id = dc.card_id and cr.user_id = p_user_id and not cr.suspended
        )
      ) then false else exists (
        select 1
        from (
          select n::smallint as ord
          -- The text is lower-cased once per card (offset 0 keeps it one value),
          -- not once per gap number.
          from (select lower(coalesce(dc.cloze_text, '')) as body offset 0) t,
            generate_series(1, 9) as n
          where dc.type = 'cloze'
            and strpos(t.body, '{{c' || n || '::') > 0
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
        where not exists (
          select 1 from public.card_reviews cr
          where cr.card_id = dc.card_id
            and cr.user_id = p_user_id
            and cr.cloze_ord = o.ord
            and (cr.suspended or cr.state <> 0)
        )
      ) end
    group by dc.project_id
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
    coalesce(lt.new_studied_today, 0) as new_studied_today,
    lr.last_review,
    coalesce(du.learning_due_count, 0) as learning_due_count,
    coalesce(du.review_due_count, 0) as review_due_count,
    coalesce(du.review_due_cards_spaced, 0) as review_due_cards_spaced,
    coalesce(ns.new_cards_spaced, 0) as new_cards_spaced,
    coalesce(lt.reviews_today, 0) as reviews_today
  from user_projects up
  inner join card_counts cc on cc.project_id = up.id
  left join due_counts du on du.project_id = up.id
  left join new_cards nc on nc.project_id = up.id
  left join logs_today lt on lt.project_id = up.id
  left join last_reviews lr on lr.project_id = up.id
  left join new_spaced ns on ns.project_id = up.id;
$$;

revoke all on function public.get_study_deck_summaries(uuid, timestamptz, timestamptz, uuid[]) from public, anon;
grant execute on function public.get_study_deck_summaries(uuid, timestamptz, timestamptz, uuid[]) to authenticated, service_role;

create or replace function public.count_new_study_cards(p_deck_id uuid, p_user_id uuid)
returns bigint
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select count(*)::bigint
  from public.cards c
  inner join public.generation_jobs gj on gj.id = c.job_id
  inner join public.sources s on s.id = gj.source_id
  where s.project_id = p_deck_id
    -- Who may ask: the signed-in owner of the deck, for themself; the
    -- service role (app tokens); or a direct database connection, which has
    -- no JWT at all. Row security never limited the last two.
    and (
      (select coalesce(auth.role(), 'service_role')) = 'service_role'
      or (
        (select auth.uid()) = p_user_id
        and s.user_id = p_user_id
        and exists (
          select 1 from public.projects p
          where p.id = p_deck_id and p.user_id = p_user_id
        )
      )
    )
    -- In this order on purpose: CASE stops at a card whose schedules are all
    -- suspended (two index probes) before reading its text for unstudied gaps.
    and case when (
      exists (
        select 1 from public.card_reviews cr
        where cr.card_id = c.id and cr.user_id = p_user_id and cr.suspended
      )
      and not exists (
        select 1 from public.card_reviews cr
        where cr.card_id = c.id and cr.user_id = p_user_id and not cr.suspended
      )
    ) then false else exists (
      select 1
      from (
        select n::smallint as ord
        -- The text is lower-cased once per card (offset 0 keeps it one value),
        -- not once per gap number.
        from (select lower(coalesce(c.cloze_text, '')) as body offset 0) t,
          generate_series(1, 9) as n
        where c.type = 'cloze'
          and strpos(t.body, '{{c' || n || '::') > 0
        union all
        select io.ord from (
          select distinct least(greatest(
            case when jsonb_typeof(r.rect->'ord') = 'number'
              then floor((r.rect->>'ord')::numeric)::int
              else 1
            end, 1), 9)::smallint as ord
          from jsonb_array_elements(
            case when c.type = 'image-occlusion'
              and jsonb_typeof(c.occlusion_data->'rects') = 'array'
              then c.occlusion_data->'rects'
              else '[]'::jsonb
            end
          ) as r(rect)
          where jsonb_typeof(r.rect) = 'object'
            and r.rect->'enabled' is distinct from 'false'::jsonb
        ) io
        union all
        select 0::smallint
        where c.type <> 'cloze'
          and not exists (
            select 1
            from jsonb_array_elements(
              case when c.type = 'image-occlusion'
                and jsonb_typeof(c.occlusion_data->'rects') = 'array'
                then c.occlusion_data->'rects'
                else '[]'::jsonb
              end
            ) as r(rect)
            where jsonb_typeof(r.rect) = 'object'
              and r.rect->'enabled' is distinct from 'false'::jsonb
          )
      ) o
      where not exists (
        select 1 from public.card_reviews cr
        where cr.card_id = c.id
          and cr.user_id = p_user_id
          and cr.cloze_ord = o.ord
          and (cr.suspended or cr.state <> 0)
      )
    ) end;
$$;

create or replace function public.fetch_new_study_cards(
  p_deck_id uuid,
  p_user_id uuid,
  p_limit int
)
returns table (
  id uuid,
  type text,
  front text,
  back text,
  cloze_text text,
  extra text,
  occlusion_data jsonb,
  sort_order int
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select c.id, c.type, c.front, c.back, c.cloze_text, c.extra, c.occlusion_data, c.sort_order
  from public.cards c
  inner join public.generation_jobs gj on gj.id = c.job_id
  inner join public.sources s on s.id = gj.source_id
  where s.project_id = p_deck_id
    -- Who may ask: the signed-in owner of the deck, for themself; the
    -- service role (app tokens); or a direct database connection, which has
    -- no JWT at all. Row security never limited the last two.
    and (
      (select coalesce(auth.role(), 'service_role')) = 'service_role'
      or (
        (select auth.uid()) = p_user_id
        and s.user_id = p_user_id
        and exists (
          select 1 from public.projects p
          where p.id = p_deck_id and p.user_id = p_user_id
        )
      )
    )
    -- In this order on purpose: CASE stops at a card whose schedules are all
    -- suspended (two index probes) before reading its text for unstudied gaps.
    and case when (
      exists (
        select 1 from public.card_reviews cr
        where cr.card_id = c.id and cr.user_id = p_user_id and cr.suspended
      )
      and not exists (
        select 1 from public.card_reviews cr
        where cr.card_id = c.id and cr.user_id = p_user_id and not cr.suspended
      )
    ) then false else exists (
      select 1
      from (
        select n::smallint as ord
        -- The text is lower-cased once per card (offset 0 keeps it one value),
        -- not once per gap number.
        from (select lower(coalesce(c.cloze_text, '')) as body offset 0) t,
          generate_series(1, 9) as n
        where c.type = 'cloze'
          and strpos(t.body, '{{c' || n || '::') > 0
        union all
        select io.ord from (
          select distinct least(greatest(
            case when jsonb_typeof(r.rect->'ord') = 'number'
              then floor((r.rect->>'ord')::numeric)::int
              else 1
            end, 1), 9)::smallint as ord
          from jsonb_array_elements(
            case when c.type = 'image-occlusion'
              and jsonb_typeof(c.occlusion_data->'rects') = 'array'
              then c.occlusion_data->'rects'
              else '[]'::jsonb
            end
          ) as r(rect)
          where jsonb_typeof(r.rect) = 'object'
            and r.rect->'enabled' is distinct from 'false'::jsonb
        ) io
        union all
        select 0::smallint
        where c.type <> 'cloze'
          and not exists (
            select 1
            from jsonb_array_elements(
              case when c.type = 'image-occlusion'
                and jsonb_typeof(c.occlusion_data->'rects') = 'array'
                then c.occlusion_data->'rects'
                else '[]'::jsonb
              end
            ) as r(rect)
            where jsonb_typeof(r.rect) = 'object'
              and r.rect->'enabled' is distinct from 'false'::jsonb
          )
      ) o
      where not exists (
        select 1 from public.card_reviews cr
        where cr.card_id = c.id
          and cr.user_id = p_user_id
          and cr.cloze_ord = o.ord
          and (cr.suspended or cr.state <> 0)
      )
    ) end
  order by c.sort_order, c.id
  limit greatest(p_limit, 0);
$$;

revoke all on function public.count_new_study_cards(uuid, uuid) from public, anon;
revoke all on function public.fetch_new_study_cards(uuid, uuid, int) from public, anon;
grant execute on function public.count_new_study_cards(uuid, uuid) to authenticated, service_role;
grant execute on function public.fetch_new_study_cards(uuid, uuid, int) to authenticated, service_role;

create or replace function public.get_deck_scheduled_reviews(p_deck_id uuid, p_user_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'stability', cr.stability,
    'stability_fast', cr.stability_fast,
    'fsrs_version', cr.fsrs_version,
    'difficulty', cr.difficulty,
    'state', cr.state,
    'due', cr.due,
    'last_review', cr.last_review,
    'scheduled_days', cr.scheduled_days,
    'reps', cr.reps,
    'lapses', cr.lapses,
    'learning_steps', cr.learning_steps
  )), '[]'::jsonb)
  from public.card_reviews cr
  inner join public.cards c on c.id = cr.card_id
  inner join public.generation_jobs gj on gj.id = c.job_id
  inner join public.sources s on s.id = gj.source_id
  where s.project_id = p_deck_id
    -- Who may ask: the signed-in owner of the deck, for themself; the
    -- service role (app tokens); or a direct database connection, which has
    -- no JWT at all. Row security never limited the last two.
    and (
      (select coalesce(auth.role(), 'service_role')) = 'service_role'
      or (
        (select auth.uid()) = p_user_id
        and s.user_id = p_user_id
        and exists (
          select 1 from public.projects p
          where p.id = p_deck_id and p.user_id = p_user_id
        )
      )
    )
    and cr.user_id = p_user_id
    and cr.suspended = false
    and cr.state <> 0;
$$;

revoke all on function public.get_deck_scheduled_reviews(uuid, uuid) from public, anon;
grant execute on function public.get_deck_scheduled_reviews(uuid, uuid) to authenticated, service_role;
