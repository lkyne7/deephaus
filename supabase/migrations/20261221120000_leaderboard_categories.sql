-- Leaderboard categories: reviews, current streak, retention and cards learned.
--
-- Returns the top rows, the rows around the caller (so they can see who is
-- just above and just below them) and how many people are ranked. Ranks are
-- counted among users with a public profile, so they have no gaps.
--
--   reviews   reviews in the period (undone ones left out)
--   streak    current run of study days in each user's own timezone and
--             rollover hour, alive if it reaches today or yesterday; the
--             period does not apply
--   retention share of regular-study reviews recalled (not Again) in the
--             period, the app's own retention figure; needs at least
--             p_min_reviews of them so a handful of reviews cannot top it
--   learned   new cards seen for the first time in the period
--
-- The older get_review_leaderboard stays for phone builds that still call it.

create or replace function public.get_leaderboard(
  p_category text,
  p_period_start timestamptz default null,
  p_max_rows integer default 10,
  p_user_id uuid default null,
  p_neighbors integer default 2,
  p_min_reviews integer default 50
)
returns table (
  user_id uuid,
  username text,
  value double precision,
  rank bigint,
  place bigint,
  total bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_category not in ('reviews', 'streak', 'retention', 'learned') then
    raise exception 'Unknown leaderboard category %', p_category using errcode = '22023';
  end if;

  return query
  with logs as (
    select rl.user_id, rl.review, rl.rating, rl.state, rl.context, rl.card_id
    from public.review_logs rl
    where not rl.undone
      and (p_category = 'streak' or p_period_start is null or rl.review >= p_period_start)
  ),
  rules as (
    select up.user_id,
           public.known_time_zone_or_utc(s.timezone) as time_zone,
           least(23, greatest(0, coalesce(s.day_start_hour, 4))) as day_start_hour
    from public.user_profiles up
    left join public.user_study_settings s on s.user_id = up.user_id
    where p_category = 'streak'
  ),
  study_days as (
    select distinct l.user_id,
           public.study_day_of(l.review, r.time_zone, r.day_start_hour) as day
    from logs l
    join rules r on r.user_id = l.user_id
  ),
  runs as (
    select d.user_id,
           max(d.day) as last_day,
           count(*)::double precision as days
    from (
      select sd.user_id, sd.day,
             sd.day - (row_number() over (partition by sd.user_id order by sd.day))::integer as grp
      from study_days sd
    ) d
    group by d.user_id, d.grp
  ),
  scores as (
    select l.user_id, count(*)::double precision as value
    from logs l
    where p_category = 'reviews'
    group by l.user_id
    union all
    select ru.user_id, max(ru.days)
    from runs ru
    join rules r on r.user_id = ru.user_id
    where ru.last_day >= public.study_day_of(now(), r.time_zone, r.day_start_hour) - 1
    group by ru.user_id
    union all
    select l.user_id,
           (count(*) filter (where l.rating >= 2))::double precision / count(*)
    from logs l
    where p_category = 'retention' and l.context = 'study'
    group by l.user_id
    having count(*) >= greatest(p_min_reviews, 1)
    union all
    select l.user_id, count(distinct l.card_id)::double precision
    from logs l
    where p_category = 'learned' and l.state = 0
    group by l.user_id
  ),
  ranked as (
    select sc.user_id,
           up.username,
           sc.value,
           rank() over (order by sc.value desc) as rank,
           row_number() over (order by sc.value desc, up.username) as place,
           count(*) over () as total
    from scores sc
    join public.user_profiles up on up.user_id = sc.user_id
    where sc.value > 0
  ),
  mine as (
    select rk.place from ranked rk where rk.user_id = p_user_id
  )
  select rk.user_id, rk.username, rk.value, rk.rank, rk.place, rk.total
  from ranked rk
  where rk.place <= greatest(p_max_rows, 1)
     or exists (
       select 1 from mine m
       where rk.place between m.place - greatest(p_neighbors, 0) and m.place + greatest(p_neighbors, 0)
     )
  order by rk.place;
end;
$$;

revoke execute on function public.get_leaderboard(text, timestamptz, integer, uuid, integer, integer)
  from anon, authenticated, public;
grant execute on function public.get_leaderboard(text, timestamptz, integer, uuid, integer, integer)
  to service_role;
