-- Per-deck study counts answer within the time limit on large decks.
--
-- count_new_study_cards, fetch_new_study_cards, count_due_study_cards and
-- count_new_reviews_today_for_deck ran as the caller, so row security applied
-- to every table they read. They already filter by the user, but each
-- card_reviews / review_logs row still re-proved ownership through
-- cards -> generation_jobs -> sources -> projects, every one of those with
-- its own policy subquery, and the new-card check probes card_reviews up to
-- three times per card. On staging that was ~23 index lookups per review row
-- and 44 ms of planning per call.
--
-- Production's statistics on 2026-12-01 (calls, mean, worst; signed-in users
-- are cut off at 8 s):
--   count_due_study_cards              68,635  169 ms  7.86 s
--   count_new_study_cards              66,538  174 ms  7.79 s
--   count_new_reviews_today_for_deck   70,523   45 ms  7.44 s
--   fetch_new_study_cards                 953  ~280 ms 7.89 s
-- The new-card functions failed with "canceling statement due to statement
-- timeout" on large decks (GET /api/decks/[id]/simulate on 2026-11-26 and
-- 2026-12-01, and the study queue). /api/study/decks runs the three counts
-- for every deck at once.
--
-- All four now run as their owner and check once, up front, what row
-- security checked per row: the caller is p_user_id and owns the deck and its
-- sources (the policies on projects, sources, card_reviews and review_logs
-- are all owner-only). Anyone else gets nothing. The service role and direct
-- database connections (no JWT), which row security never limited, get what
-- they got. The queries are otherwise unchanged; the new-card predicate is
-- still mirrored by packages/local-db/src/queries/study.ts.
--
-- Same names, arguments and results, so builds from before this migration
-- keep working. Staging check (rolled back): identical counts and card lists
-- for all 31 decks of the test account; the same four calls on its largest
-- deck took 36 ms instead of 254 ms.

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
    and not (
      exists (
        select 1 from public.card_reviews cr
        where cr.card_id = c.id and cr.user_id = p_user_id and cr.suspended
      )
      and not exists (
        select 1 from public.card_reviews cr
        where cr.card_id = c.id and cr.user_id = p_user_id and not cr.suspended
      )
    )
    and exists (
      select 1
      from (
        select n::smallint as ord
        from generate_series(1, 9) as n
        where c.type = 'cloze'
          and strpos(lower(coalesce(c.cloze_text, '')), '{{c' || n || '::') > 0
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
    );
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
    and not (
      exists (
        select 1 from public.card_reviews cr
        where cr.card_id = c.id and cr.user_id = p_user_id and cr.suspended
      )
      and not exists (
        select 1 from public.card_reviews cr
        where cr.card_id = c.id and cr.user_id = p_user_id and not cr.suspended
      )
    )
    and exists (
      select 1
      from (
        select n::smallint as ord
        from generate_series(1, 9) as n
        where c.type = 'cloze'
          and strpos(lower(coalesce(c.cloze_text, '')), '{{c' || n || '::') > 0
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
    )
  order by c.sort_order, c.id
  limit greatest(p_limit, 0);
$$;

create or replace function public.count_due_study_cards(
  p_deck_id uuid,
  p_user_id uuid,
  p_now timestamptz
)
returns bigint
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select count(*)::bigint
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
    and cr.state <> 0
    and cr.due <= p_now;
$$;

create or replace function public.count_new_reviews_today_for_deck(
  p_deck_id uuid,
  p_user_id uuid,
  p_start_of_day timestamptz
)
returns bigint
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select count(*)::bigint
  from (select * from public.review_logs where not undone) rl
  inner join public.cards c on c.id = rl.card_id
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
    and rl.user_id = p_user_id
    and rl.state = 0
    and rl.review >= p_start_of_day;
$$;

revoke all on function public.count_new_study_cards(uuid, uuid) from public, anon;
revoke all on function public.fetch_new_study_cards(uuid, uuid, int) from public, anon;
grant execute on function public.count_new_study_cards(uuid, uuid) to authenticated, service_role;
grant execute on function public.fetch_new_study_cards(uuid, uuid, int) to authenticated, service_role;
revoke all on function public.count_due_study_cards(uuid, uuid, timestamptz) from public, anon;
revoke all on function public.count_new_reviews_today_for_deck(uuid, uuid, timestamptz) from public, anon;
grant execute on function public.count_due_study_cards(uuid, uuid, timestamptz) to authenticated, service_role;
grant execute on function public.count_new_reviews_today_for_deck(uuid, uuid, timestamptz) to authenticated, service_role;
