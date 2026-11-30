-- Study days, and so the streak, follow the user's own day.
--
-- Until now study days were UTC calendar dates. A student in New York who
-- studied Monday at 6 pm (23:00 UTC Monday) and Tuesday at 9 pm (02:00 UTC
-- Wednesday) had no Tuesday at all and lost their streak. Reviews done today
-- already count from the user's own rollover (their saved timezone and "next
-- day starts at" hour, passed in as p_start_of_day), so the two figures on the
-- dashboard disagreed.
--
-- Now a review's study day is its date in the saved timezone, a day earlier
-- when it happened before the rollover hour: the same rule as studyDayKey in
-- packages/scheduling/src/day-start.ts, which the server and the phone use
-- for "today" when they count the streak. No saved timezone, or one Postgres
-- does not know, means UTC, which is what the server's clock reads too.
--
-- Same signatures as before, so builds from before this migration keep
-- working; they read the new study-day dates as before, against UTC "today".
-- get_dashboard_metrics is the 20261109140000 version apart from study_days.

-- The timezone if Postgres knows it, else UTC. Checked once per call (an
-- unknown name in "at time zone" raises an error and fails the dashboard).
create or replace function public.known_time_zone_or_utc(p_time_zone text)
returns text
language plpgsql
stable
set search_path = public
as $$
begin
  if p_time_zone is null or btrim(p_time_zone) = '' then
    return 'UTC';
  end if;
  perform now() at time zone p_time_zone;
  return p_time_zone;
exception when others then
  return 'UTC';
end;
$$;

-- The user's day rule: saved timezone (UTC when unset) and rollover hour
-- (4 am when unset, clamped to 0-23 as clampDayStartHour does).
create or replace function public.user_study_day_rule(p_user_id uuid)
returns table (time_zone text, day_start_hour integer)
language sql
stable
security invoker
set search_path = public
as $$
  select
    public.known_time_zone_or_utc(s.timezone),
    least(23, greatest(0, coalesce(s.day_start_hour, 4)))
  from (select 1) one
  left join public.user_study_settings s on s.user_id = p_user_id;
$$;

-- The study day a moment belongs to: the wall-clock date in the timezone,
-- less the rollover hour. Wall-clock arithmetic, so a day that gains or loses
-- an hour to daylight saving still turns over at the rollover hour.
create or replace function public.study_day_of(
  p_at timestamptz,
  p_time_zone text,
  p_day_start_hour integer
)
returns date
language sql
immutable
parallel safe
as $$
  select ((p_at at time zone p_time_zone) - make_interval(hours => p_day_start_hour))::date;
$$;

create or replace function public.get_user_study_days(
  p_user_id uuid,
  p_since timestamptz
)
returns table (day date)
language sql
stable
security invoker
set search_path = public
as $$
  select distinct public.study_day_of(rl.review, rule.time_zone, rule.day_start_hour) as day
  from (select * from public.review_logs where not undone) rl
  cross join public.user_study_day_rule(p_user_id) rule
  where rl.user_id = p_user_id
    and rl.review >= p_since;
$$;

create or replace function public.get_dashboard_metrics(
  p_user_id uuid,
  p_now timestamptz,
  p_start_of_day timestamptz,
  p_recent_since timestamptz,
  p_streak_since timestamptz
)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  with user_projects as (
    select id from public.projects where user_id = p_user_id
  ),
  deck_cards as (
    select s.project_id, c.id as card_id
    from public.cards c
    inner join public.generation_jobs gj on gj.id = c.job_id
    inner join public.sources s on s.id = gj.source_id
    where s.project_id in (select id from user_projects)
  ),
  card_counts as (
    select project_id, count(*)::bigint as card_count
    from deck_cards
    group by project_id
  ),
  due_counts as (
    select s.project_id, count(*)::bigint as due_count
    from public.card_reviews cr
    inner join public.cards c on c.id = cr.card_id
    inner join public.generation_jobs gj on gj.id = c.job_id
    inner join public.sources s on s.id = gj.source_id
    where cr.user_id = p_user_id
      and cr.suspended = false
      and cr.state <> 0
      and cr.due <= p_now
    group by s.project_id
  ),
  new_cards as (
    select dc.project_id, count(*)::bigint as new_card_count
    from deck_cards dc
    left join public.card_reviews cr
      on cr.card_id = dc.card_id and cr.user_id = p_user_id
    where cr.card_id is null or cr.state = 0
    group by dc.project_id
  ),
  new_today as (
    select s.project_id, count(*)::bigint as new_studied_today
    from (select * from public.review_logs where not undone) rl
    inner join public.cards c on c.id = rl.card_id
    inner join public.generation_jobs gj on gj.id = c.job_id
    inner join public.sources s on s.id = gj.source_id
    where rl.user_id = p_user_id
      and rl.state = 0
      and rl.review >= p_start_of_day
    group by s.project_id
  ),
  last_reviews as (
    select s.project_id, max(rl.review) as last_review
    from (select * from public.review_logs where not undone) rl
    inner join public.cards c on c.id = rl.card_id
    inner join public.generation_jobs gj on gj.id = c.job_id
    inner join public.sources s on s.id = gj.source_id
    where rl.user_id = p_user_id
    group by s.project_id
  ),
  -- Primary (lowest cloze_ord) review per card → global card-state breakdown.
  primary_review as (
    select distinct on (dc.card_id)
      dc.card_id,
      cr.state,
      coalesce(cr.suspended, false) as suspended
    from deck_cards dc
    left join public.card_reviews cr
      on cr.card_id = dc.card_id and cr.user_id = p_user_id
    order by dc.card_id, cr.cloze_ord asc nulls first
  ),
  state_breakdown as (
    select
      count(*) filter (where coalesce(state, 0) = 0)::bigint as state_new,
      count(*) filter (where state = 1)::bigint as state_learning,
      count(*) filter (where state = 2)::bigint as state_review,
      count(*) filter (where state = 3)::bigint as state_relearning
    from primary_review
    where suspended = false
  ),
  review_aggregates as (
    select
      count(*) filter (where rl.review >= p_start_of_day)::bigint as reviewed_today,
      count(*) filter (where rl.review >= p_recent_since and rl.context = 'study')::bigint as recent_total,
      count(*) filter (where rl.review >= p_recent_since and rl.context = 'study' and rl.rating >= 2)::bigint as recent_passed,
      count(*) filter (where rl.review >= p_start_of_day and rl.state = 0)::bigint as cards_learned_today
    from (select * from public.review_logs where not undone) rl
    where rl.user_id = p_user_id
      and rl.review >= least(p_recent_since, p_start_of_day)
  ),
  study_days as (
    select coalesce(
      array_agg(distinct public.study_day_of(rl.review, rule.time_zone, rule.day_start_hour)),
      array[]::date[]
    ) as days
    from (select * from public.review_logs where not undone) rl
    cross join public.user_study_day_rule(p_user_id) rule
    where rl.user_id = p_user_id
      and rl.review >= p_streak_since
  ),
  per_deck as (
    select
      up.id as project_id,
      coalesce(cc.card_count, 0) as card_count,
      coalesce(dc.due_count, 0) as due_count,
      coalesce(nc.new_card_count, 0) as new_card_count,
      coalesce(nt.new_studied_today, 0) as new_studied_today,
      lr.last_review
    from user_projects up
    inner join card_counts cc on cc.project_id = up.id
    left join due_counts dc on dc.project_id = up.id
    left join new_cards nc on nc.project_id = up.id
    left join new_today nt on nt.project_id = up.id
    left join last_reviews lr on lr.project_id = up.id
  )
  select jsonb_build_object(
    'per_deck', coalesce((
      select jsonb_agg(jsonb_build_object(
        'project_id', pd.project_id,
        'card_count', pd.card_count,
        'due_count', pd.due_count,
        'new_card_count', pd.new_card_count,
        'new_studied_today', pd.new_studied_today,
        'last_review', pd.last_review
      ))
      from per_deck pd
    ), '[]'::jsonb),
    'state_breakdown', jsonb_build_object(
      'new', sb.state_new,
      'learning', sb.state_learning,
      'review', sb.state_review,
      'relearning', sb.state_relearning
    ),
    'total_cards', coalesce((select sum(card_count) from card_counts), 0),
    'reviewed_today', ra.reviewed_today,
    'recent_total', ra.recent_total,
    'recent_passed', ra.recent_passed,
    'cards_learned_today', ra.cards_learned_today,
    'study_days', to_jsonb(sd.days)
  )
  from state_breakdown sb, review_aggregates ra, study_days sd;
$$;

notify pgrst, 'reload schema';
