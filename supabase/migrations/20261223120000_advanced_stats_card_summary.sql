-- Insights' card numbers in one database call.
--
-- /api/stats/advanced used to list every card of the user's decks through the
-- API (1,000 a page) and then read each card's schedule 200 cards at a time,
-- one request after another. For an account with an AnKing import (about
-- 32,000 cards) that was 32 + 160 sequential requests and 17-20 s before
-- Insights could show anything.
--
-- This function reads the decks' cards once, the user's schedules once and the
-- user's recent review logs once, stacked with UNION ALL and grouped by card
-- (the same shape as get_study_deck_summaries), and returns only the totals
-- the page shows. The rules are the ones getAdvancedStats applied per card:
--   * a card's schedule is its first by cloze_ord;
--   * no schedule, or state 0, is new (suspended or not);
--   * suspended counts only cards that have left new;
--   * learning/young/mature leave suspended cards out; mature is review state
--     with an interval of at least 21 days;
--   * the mean interval is over review-state cards, the mean difficulty over
--     every card that has left new, suspended ones included;
--   * the forecast counts unsuspended cards that have left new, overdue ones
--     on today. p_day_starts holds when each forecast day begins, today first,
--     with the end of the last day as the final element; bucket i (1-based)
--     is the day starting at p_day_starts[i].
--   * per deck: unsuspended due cards, unsuspended mature cards, and the
--     grades (and grades of Hard or better) since p_logs_since;
--   * total_reviews: every grade of these cards that was not undone. For one
--     deck this replaces a count through the cards/jobs/sources join that
--     took about 2 s on a 20,000-review deck.

create or replace function public.get_advanced_card_stats(
  p_user_id uuid,
  p_deck_id uuid,
  p_now timestamptz,
  p_day_starts timestamptz[],
  p_logs_since timestamptz
)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
-- Room to group a large account's cards in memory rather than on disk.
set work_mem = '24MB'
as $$
  with allowed as materialized (
    -- Who may ask: the signed-in user, for themself; the service role; or a
    -- direct database connection, which has no JWT.
    select
      (select coalesce(auth.role(), 'service_role')) = 'service_role' as service,
      (select coalesce(auth.role(), 'service_role')) = 'service_role'
        or (select auth.uid()) = p_user_id as ok
  ),
  user_projects as materialized (
    select id from public.projects
    where user_id = p_user_id
      and (p_deck_id is null or id = p_deck_id)
      and (select ok from allowed)
  ),
  schedules as (
    -- The first schedule of each card, by cloze_ord.
    select distinct on (cr.card_id)
      cr.card_id, cr.state, cr.due, cr.suspended, cr.scheduled_days, cr.difficulty
    from public.card_reviews cr
    where cr.user_id = p_user_id
      and (select ok from allowed)
    order by cr.card_id, cr.cloze_ord
  ),
  facts as (
    select
      c.id as card_id,
      s.project_id::text as project_id,
      null::smallint as state,
      null::timestamptz as due,
      null::boolean as suspended,
      null::double precision as scheduled_days,
      null::double precision as difficulty,
      null::smallint as rating,
      null::boolean as recent
    from public.cards c
    inner join public.generation_jobs gj on gj.id = c.job_id
    inner join public.sources s on s.id = gj.source_id
    where s.project_id in (select id from user_projects)
      -- Row security showed a user only their own sources.
      and ((select service from allowed) or s.user_id = p_user_id)
    union all
    select sc.card_id, null, sc.state, sc.due, sc.suspended, sc.scheduled_days, sc.difficulty, null, null
    from schedules sc
    union all
    select rl.card_id, null, null, null, null, null, null, rl.rating, rl.review >= p_logs_since
    from public.review_logs rl
    where rl.user_id = p_user_id
      and not rl.undone
      and (select ok from allowed)
  ),
  per_card as (
    select
      max(f.project_id) as project_id,
      coalesce(max(f.state), 0) as state,
      max(f.due) as due,
      coalesce(bool_or(f.suspended), false) as suspended,
      max(f.scheduled_days) as scheduled_days,
      max(f.difficulty) as difficulty,
      count(f.rating) as all_reviews,
      count(*) filter (where f.recent) as reviews,
      count(*) filter (where f.recent and f.rating >= 2) as passed
    from facts f
    group by f.card_id
  ),
  deck_cards as materialized (
    select * from per_card where project_id is not null
  ),
  totals as (
    select
      count(*) filter (where state = 0) as new_cards,
      count(*) filter (where state = 1) as state_learning,
      count(*) filter (where state = 2) as state_review,
      count(*) filter (where state = 3) as state_relearning,
      count(*) filter (where state <> 0 and suspended) as suspended,
      count(*) filter (where state in (1, 3) and not suspended) as learning,
      count(*) filter (where state = 2 and not suspended and scheduled_days < 21) as young,
      count(*) filter (where state = 2 and not suspended and scheduled_days >= 21) as mature,
      coalesce(sum(scheduled_days) filter (where state = 2), 0) as interval_sum,
      count(*) filter (where state = 2) as interval_count,
      coalesce(sum(difficulty) filter (where state <> 0), 0) as difficulty_sum,
      count(*) filter (where state <> 0) as difficulty_count,
      coalesce(sum(all_reviews), 0) as total_reviews
    from deck_cards
  ),
  forecast as (
    select
      greatest(1, case when due <= p_now then 1 else width_bucket(due, p_day_starts) end) as bucket,
      count(*) as cards
    from deck_cards
    where state <> 0
      and not suspended
      and due < p_day_starts[array_length(p_day_starts, 1)]
    group by 1
  ),
  per_deck as (
    select
      project_id,
      count(*) filter (where state <> 0 and not suspended and due <= p_now) as due,
      count(*) filter (where state = 2 and not suspended and scheduled_days >= 21) as mature,
      coalesce(sum(reviews), 0) as reviews,
      coalesce(sum(passed), 0) as passed
    from deck_cards
    group by project_id
  )
  select jsonb_build_object(
    'totals', (select to_jsonb(t) from totals t),
    'forecast', coalesce((select jsonb_agg(jsonb_build_object('bucket', bucket, 'cards', cards)) from forecast), '[]'::jsonb),
    'per_deck', coalesce((select jsonb_agg(to_jsonb(d)) from per_deck d), '[]'::jsonb)
  );
$$;

revoke all on function public.get_advanced_card_stats(uuid, uuid, timestamptz, timestamptz[], timestamptz) from public, anon;
grant execute on function public.get_advanced_card_stats(uuid, uuid, timestamptz, timestamptz[], timestamptz) to authenticated, service_role;
