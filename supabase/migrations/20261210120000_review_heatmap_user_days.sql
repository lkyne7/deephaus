-- The activity heatmap counts reviews in the user's own days.
--
-- review_counts_by_day grouped by UTC calendar date, and it predates undo, so
-- it also counted reviews that had been taken back. A student in Los Angeles
-- who studied at 6 pm saw those reviews on tomorrow's square, and the
-- heatmap's days disagreed with the streak beside it, which has followed the
-- user's study days since 20261205120000.
--
-- Now a review's day is its study day: the date in the saved timezone, a day
-- earlier before the rollover hour (study_day_of and user_study_day_rule from
-- that migration, so the two can never drift apart), and undone reviews are
-- left out, as everywhere else.
--
-- Same name, arguments and columns, so builds from before this migration keep
-- working; they still ask for a range of UTC days and now get study days back.

create or replace function public.review_counts_by_day(
  p_user_id uuid,
  p_start timestamptz,
  p_end timestamptz
)
returns table (day date, count bigint)
language sql
stable
security invoker
set search_path = public
as $$
  select
    public.study_day_of(rl.review, rule.time_zone, rule.day_start_hour) as day,
    count(*)::bigint
  from public.review_logs rl
  cross join public.user_study_day_rule(p_user_id) rule
  where rl.user_id = p_user_id
    and not rl.undone
    and rl.review >= p_start
    and rl.review <= p_end
  group by 1
  order by 1;
$$;

notify pgrst, 'reload schema';
