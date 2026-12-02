-- Deck counts and the study queue cost a fraction of the database time on
-- very large decks.
--
-- Production runs on a small shared-CPU database. After a real AnKing import
-- (28,654 cards, 33,968 schedules, 20,487 review logs in one deck) each of
-- these took 0.1-1.2 s of CPU on its own, a deck page asks for several at
-- once, and together they queued behind each other until requests hit the 8 s
-- statement limit (eight timeouts in three minutes on 2026-12-01).
--
-- Where the time went, from the plans on staging (same data, same size):
--   * get_study_deck_summaries looked up every card's schedules three times
--     and its review logs three times by index, one card at a time: 529,000
--     buffer reads for one deck. It also lower-cased each card's text nine
--     times to find its cloze gaps.
--   * count_new_study_cards and fetch_new_study_cards probed the schedules up
--     to three times per card, and the study queue ran both.
--   * The study queue paged the due schedules through the API 1,000 at a
--     time, each row checked by row security.
--   * Card search lower-cased 119 MB of card text per search (see the end).
--
-- Now each function reads the deck's cards once, the user's schedules once
-- and (for the summaries) the user's review logs once, as three plain scans
-- stacked with UNION ALL and grouped by card. There is no join between them,
-- so the plan cannot degrade into a lookup per card or a scan per row when
-- the planner misjudges how much one user has.
--
-- A card's study gaps are a bit mask instead of a set of rows: bit n is set
-- when the card has gap n (0 for a card with no gaps, 1-9 for {{cN::}} or an
-- occlusion region). "Has a gap that was never studied or suspended" is then
-- ord_mask & ~closed_mask <> 0. The rule itself is unchanged, and is still
-- mirrored by packages/local-db/src/queries/study.ts.
--
-- Names, arguments and results are unchanged, so builds from before this
-- migration keep working (get_deck_scheduled_reviews now answers in json
-- rather than jsonb, which reads the same). get_new_study_cards and
-- get_deck_due_reviews are new.

-- Bit n set for each {{cN::}} gap (N 1-9) in a cloze card's text, in either
-- letter case. Capital markers are rare, so they are only looked for in a
-- text that has "{{C" at all. Written without sub-selects so the planner
-- inlines it into the calling query.
create or replace function public.cloze_study_ord_mask(p_text text)
returns integer
language sql
immutable
parallel safe
as $$
  select
      case when strpos(p_text, '{{c1::') > 0 then 2 else 0 end
    + case when strpos(p_text, '{{c2::') > 0 then 4 else 0 end
    + case when strpos(p_text, '{{c3::') > 0 then 8 else 0 end
    + case when strpos(p_text, '{{c4::') > 0 then 16 else 0 end
    + case when strpos(p_text, '{{c5::') > 0 then 32 else 0 end
    + case when strpos(p_text, '{{c6::') > 0 then 64 else 0 end
    + case when strpos(p_text, '{{c7::') > 0 then 128 else 0 end
    + case when strpos(p_text, '{{c8::') > 0 then 256 else 0 end
    + case when strpos(p_text, '{{c9::') > 0 then 512 else 0 end
    | case when strpos(p_text, '{{C') > 0 then
      case when strpos(p_text, '{{C1::') > 0 then 2 else 0 end
      + case when strpos(p_text, '{{C2::') > 0 then 4 else 0 end
      + case when strpos(p_text, '{{C3::') > 0 then 8 else 0 end
      + case when strpos(p_text, '{{C4::') > 0 then 16 else 0 end
      + case when strpos(p_text, '{{C5::') > 0 then 32 else 0 end
      + case when strpos(p_text, '{{C6::') > 0 then 64 else 0 end
      + case when strpos(p_text, '{{C7::') > 0 then 128 else 0 end
      + case when strpos(p_text, '{{C8::') > 0 then 256 else 0 end
      + case when strpos(p_text, '{{C9::') > 0 then 512 else 0 end
    else 0 end;
$$;

-- Bit n set for each enabled occlusion region's gap (1-9); bit 0 when the
-- card has no enabled region and so studies as one plain card.
create or replace function public.occlusion_study_ord_mask(p_occlusion jsonb)
returns integer
language sql
immutable
parallel safe
as $$
  select coalesce(nullif(bit_or(1 << o.ord), 0), 1)
  from (
    select least(greatest(
      case when jsonb_typeof(r.rect->'ord') = 'number'
        then floor((r.rect->>'ord')::numeric)::int
        else 1
      end, 1), 9) as ord
    from jsonb_array_elements(
      case when jsonb_typeof(p_occlusion->'rects') = 'array'
        then p_occlusion->'rects'
        else '[]'::jsonb
      end
    ) as r(rect)
    where jsonb_typeof(r.rect) = 'object'
      and r.rect->'enabled' is distinct from 'false'::jsonb
  ) o;
$$;

-- A card's study gaps as a bit mask. Only occlusion cards cost a function
-- call; the rest is inlined into the calling query.
create or replace function public.card_study_ord_mask(p_type text, p_cloze_text text, p_occlusion jsonb)
returns integer
language sql
immutable
parallel safe
as $$
  select case
    when p_type = 'cloze' then public.cloze_study_ord_mask(p_cloze_text)
    when p_type = 'image-occlusion' then public.occlusion_study_ord_mask(p_occlusion)
    when p_type is null then 0
    else 1
  end;
$$;

revoke all on function public.cloze_study_ord_mask(text) from public, anon, authenticated;
revoke all on function public.occlusion_study_ord_mask(jsonb) from public, anon, authenticated;
revoke all on function public.card_study_ord_mask(text, text, jsonb) from public, anon, authenticated;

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
-- Room to group a large account's cards in memory rather than on disk.
set work_mem = '24MB'
as $$
  with user_projects as materialized (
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
  facts as (
    -- One row per card in the decks asked for.
    select
      c.id as card_id,
      s.project_id::text as project_id,
      public.card_study_ord_mask(c.type, c.cloze_text, c.occlusion_data) as ord_mask,
      null::boolean as suspended,
      null::integer as closed_bit,
      null::boolean as is_due,
      null::smallint as state,
      null::smallint as ord,
      null::timestamptz as review,
      null::boolean as today,
      null::smallint as log_state,
      null::smallint as log_ord
    from public.cards c
    inner join public.generation_jobs gj on gj.id = c.job_id
    inner join public.sources s on s.id = gj.source_id
    where s.project_id in (select id from user_projects)
      -- Row security showed a user only their own sources.
      and (
        (select coalesce(auth.role(), 'service_role')) = 'service_role'
        or s.user_id = p_user_id
      )
    union all
    -- One row per schedule of the user's. A gap is closed (no longer new)
    -- once it was studied or suspended.
    select
      cr.card_id, null, null,
      cr.suspended,
      case when (cr.suspended or cr.state <> 0) and cr.cloze_ord between 0 and 30
        then 1 << cr.cloze_ord else 0 end,
      not cr.suspended and cr.state <> 0 and cr.due <= p_now,
      cr.state,
      cr.cloze_ord,
      null, null, null, null
    from public.card_reviews cr
    where cr.user_id = p_user_id
    union all
    -- One row per grade of the user's (undone grades don't count).
    select
      rl.card_id, null, null, null, null, null, null, null,
      rl.review,
      rl.review >= p_start_of_day,
      rl.state,
      rl.cloze_ord
    from public.review_logs rl
    where rl.user_id = p_user_id
      and not rl.undone
  ),
  per_card as (
    select
      max(f.project_id) as project_id,
      max(f.ord_mask) as ord_mask,
      -- Suspended as a whole: it has schedules and all of them are suspended.
      coalesce(bool_or(f.suspended) and not bool_or(not f.suspended), false) as fully_suspended,
      coalesce(bit_or(f.closed_bit), 0) as closed_mask,
      count(*) filter (where f.is_due) as due_count,
      count(*) filter (where f.is_due and f.state in (1, 3)) as learning_due_count,
      count(*) filter (where f.is_due and f.state = 2) as review_due_count,
      coalesce(bit_or(case when f.ord between 0 and 30 then 1 << f.ord else 0 end)
        filter (where f.is_due and f.state = 2), 0) as review_due_bits,
      max(f.review) as last_review,
      count(*) filter (where f.today) as grades_today,
      count(*) filter (where f.today and f.log_state = 0) as new_grades_today,
      count(*) filter (where f.today and f.log_state = 2) as review_grades_today,
      min(f.log_ord) filter (where f.today) as min_ord_today,
      max(f.log_ord) filter (where f.today) as max_ord_today
    from facts f
    group by f.card_id
  ),
  flagged as (
    select
      pc.*,
      (pc.ord_mask & ~pc.closed_mask) <> 0 and not pc.fully_suspended as is_new,
      -- A due review waits for another day when a different gap of its card
      -- was studied today. So the card still counts when nothing of it was
      -- studied, or only the very gap that is due.
      case
        when pc.review_due_count = 0 then false
        when pc.min_ord_today is null then true
        when pc.min_ord_today = pc.max_ord_today and pc.min_ord_today between 0 and 30
          then (pc.review_due_bits & (1 << pc.min_ord_today)) <> 0
        else false
      end as review_due_spaced
    from per_card pc
    where pc.project_id is not null
  )
  select
    fl.project_id::uuid as project_id,
    count(*)::bigint as card_count,
    coalesce(sum(fl.due_count), 0)::bigint as due_count,
    -- Cards the queue can still serve as new: count_new_study_cards' rule.
    count(*) filter (where fl.is_new)::bigint as new_card_count,
    count(*) filter (where fl.fully_suspended)::bigint as suspended_card_count,
    -- due_count in cards (a cloze card is due once per gap above).
    count(*) filter (where fl.due_count > 0)::bigint as due_card_count,
    coalesce(sum(fl.new_grades_today), 0)::bigint as new_studied_today,
    max(fl.last_review) as last_review,
    coalesce(sum(fl.learning_due_count), 0)::bigint as learning_due_count,
    coalesce(sum(fl.review_due_count), 0)::bigint as review_due_count,
    count(*) filter (where fl.review_due_spaced)::bigint as review_due_cards_spaced,
    -- New cards less those spacing holds back today: a card studied today or
    -- with a review due waits.
    count(*) filter (
      where fl.is_new and fl.grades_today = 0 and fl.review_due_count = 0
    )::bigint as new_cards_spaced,
    coalesce(sum(fl.review_grades_today), 0)::bigint as reviews_today
  from flagged fl
  group by fl.project_id;
$$;

revoke all on function public.get_study_deck_summaries(uuid, timestamptz, timestamptz, uuid[])
  from public, anon;
grant execute on function public.get_study_deck_summaries(uuid, timestamptz, timestamptz, uuid[])
  to authenticated, service_role;

-- A deck's new cards: how many the queue can still serve, and the first
-- p_limit of them in deck order with their content. One implementation of the
-- rule (suspended as a whole when every schedule is suspended, otherwise new
-- while some gap was never studied or suspended); the count and the list
-- below are views of it. The study queue needs both and now makes one call.
create or replace function public.get_new_study_cards(
  p_deck_id uuid,
  p_user_id uuid,
  p_limit int default 0
)
returns json
language sql
stable
security definer
set search_path = public, pg_temp
-- Room to group a large deck's cards in memory rather than on disk.
set work_mem = '24MB'
as $$
  with facts as (
    -- The deck's cards.
    select
      c.id as card_id,
      c.sort_order,
      public.card_study_ord_mask(c.type, c.cloze_text, c.occlusion_data) as ord_mask,
      null::boolean as suspended,
      null::integer as closed_bit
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
    union all
    -- The user's schedules. A gap is closed once it was studied or suspended.
    select
      cr.card_id, null, null,
      cr.suspended,
      case when (cr.suspended or cr.state <> 0) and cr.cloze_ord between 0 and 30
        then 1 << cr.cloze_ord else 0 end
    from public.card_reviews cr
    where cr.user_id = p_user_id
  ),
  per_card as (
    select
      f.card_id,
      max(f.sort_order) as sort_order,
      max(f.ord_mask) as ord_mask,
      coalesce(bool_or(f.suspended) and not bool_or(not f.suspended), false) as fully_suspended,
      coalesce(bit_or(f.closed_bit), 0) as closed_mask
    from facts f
    group by f.card_id
  ),
  fresh as materialized (
    select pc.card_id, pc.sort_order
    from per_card pc
    -- ord_mask is null for a schedule whose card is not in this deck.
    where pc.ord_mask is not null
      and not pc.fully_suspended
      and (pc.ord_mask & ~pc.closed_mask) <> 0
  ),
  picked as (
    select f.card_id, f.sort_order
    from fresh f
    order by f.sort_order, f.card_id
    limit greatest(p_limit, 0)
  )
  select json_build_object(
    'total', (select count(*) from fresh),
    -- Content only for the cards returned.
    'cards', coalesce((
      select json_agg(t order by t.sort_order, t.id)
      from (
        select c.id, c.type, c.front, c.back, c.cloze_text, c.extra, c.occlusion_data, c.sort_order
        from picked
        inner join public.cards c on c.id = picked.card_id
      ) t
    ), '[]'::json)
  );
$$;

create or replace function public.count_new_study_cards(p_deck_id uuid, p_user_id uuid)
returns bigint
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select (public.get_new_study_cards(p_deck_id, p_user_id, 0)->>'total')::bigint;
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
  select x.id, x.type, x.front, x.back, x.cloze_text, x.extra, x.occlusion_data, x.sort_order
  from json_to_recordset(public.get_new_study_cards(p_deck_id, p_user_id, p_limit)->'cards') as x(
    id uuid, type text, front text, back text, cloze_text text, extra text, occlusion_data jsonb, sort_order int
  )
  order by x.sort_order, x.id;
$$;

revoke all on function public.get_new_study_cards(uuid, uuid, int) from public, anon;
revoke all on function public.count_new_study_cards(uuid, uuid) from public, anon;
revoke all on function public.fetch_new_study_cards(uuid, uuid, int) from public, anon;
grant execute on function public.get_new_study_cards(uuid, uuid, int) to authenticated, service_role;
grant execute on function public.count_new_study_cards(uuid, uuid) to authenticated, service_role;
grant execute on function public.fetch_new_study_cards(uuid, uuid, int) to authenticated, service_role;

-- New cards first studied in a deck since the day began. Reads today's grades
-- (a handful, by index) and looks up their cards, instead of looking up the
-- grades of every card in the deck.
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
  with graded as materialized (
    select rl.card_id
    from public.review_logs rl
    where rl.user_id = p_user_id
      and rl.state = 0
      and rl.review >= p_start_of_day
      and not rl.undone
  )
  select count(*)::bigint
  from graded g
  inner join public.cards c on c.id = g.card_id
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
    );
$$;

revoke all on function public.count_new_reviews_today_for_deck(uuid, uuid, timestamptz) from public, anon;
grant execute on function public.count_new_reviews_today_for_deck(uuid, uuid, timestamptz)
  to authenticated, service_role;

-- A deck's unsuspended, already-studied schedules that fall due in a window,
-- in one answer, with each card's type and position but not its content. The
-- study queue read these through the API 1,000 rows at a time with row
-- security checking every row; a deck with 3,343 due took four requests.
-- The user's due schedules are read first (by index) and their cards looked
-- up, rather than every card of the deck looked up in the schedules.
--
--   due now:      p_due_through = now
--   learn ahead:  p_due_after = now, p_due_through = horizon, p_states = {1,3}
--   study ahead:  p_due_after = now, p_due_before = until,    p_states = {2}
create or replace function public.get_deck_due_reviews(
  p_deck_id uuid,
  p_user_id uuid,
  p_due_after timestamptz default null,
  p_due_through timestamptz default null,
  p_due_before timestamptz default null,
  p_states smallint[] default null
)
returns json
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with due as materialized (
    select
      cr.card_id, cr.cloze_ord, cr.due, cr.stability, cr.difficulty, cr.elapsed_days,
      cr.scheduled_days, cr.reps, cr.lapses, cr.state, cr.last_review, cr.learning_steps,
      cr.stability_fast, cr.fsrs_version, cr.suspended
    from public.card_reviews cr
    where cr.user_id = p_user_id
      and cr.suspended = false
      and cr.state <> 0
      and (p_due_after is null or cr.due > p_due_after)
      and (p_due_through is null or cr.due <= p_due_through)
      and (p_due_before is null or cr.due < p_due_before)
      and (p_states is null or cr.state = any(p_states))
  )
  select coalesce(json_agg(t order by t.card_id, t.cloze_ord), '[]'::json)
  from (
    select d.*, c.type, c.sort_order
    from due d
    inner join public.cards c on c.id = d.card_id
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
  ) t;
$$;

revoke all on function public.get_deck_due_reviews(uuid, uuid, timestamptz, timestamptz, timestamptz, smallint[])
  from public, anon;
grant execute on function public.get_deck_due_reviews(uuid, uuid, timestamptz, timestamptz, timestamptz, smallint[])
  to authenticated, service_role;

-- The forecast's scheduled reviews, read the same way: the user's schedules
-- first, then their cards. Plain json is half the work of jsonb for a list
-- this long, hence the new return type (callers parse either the same way).
drop function if exists public.get_deck_scheduled_reviews(uuid, uuid);

create function public.get_deck_scheduled_reviews(p_deck_id uuid, p_user_id uuid)
returns json
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with scheduled as materialized (
    select
      cr.card_id, cr.stability, cr.stability_fast, cr.fsrs_version, cr.difficulty, cr.state,
      cr.due, cr.last_review, cr.scheduled_days, cr.reps, cr.lapses, cr.learning_steps
    from public.card_reviews cr
    where cr.user_id = p_user_id
      and cr.suspended = false
      and cr.state <> 0
  )
  select coalesce(json_agg(t), '[]'::json)
  from (
    select
      sc.stability, sc.stability_fast, sc.fsrs_version, sc.difficulty, sc.state,
      sc.due, sc.last_review, sc.scheduled_days, sc.reps, sc.lapses, sc.learning_steps
    from scheduled sc
    inner join public.cards c on c.id = sc.card_id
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
  ) t;
$$;

revoke all on function public.get_deck_scheduled_reviews(uuid, uuid) from public, anon;
grant execute on function public.get_deck_scheduled_reviews(uuid, uuid) to authenticated, service_role;

-- Card search (the Cards page and the search box) reads every card's four
-- text fields. On the AnKing deck that is 119 MB of text, most of it in
-- "extra", and matching it without regard to case took 0.8 s of CPU per
-- search: ILIKE lower-cases each field by the database's language rules
-- first. For a search made only of ASCII characters that is wasted work, so
-- those now fold case byte by byte: the same cards (except a text spelled
-- with the Kelvin sign or a dotted capital I where the search has k or i) in
-- 0.35 s. Searches with other characters work as before. Otherwise this is
-- 20261212120000's function unchanged.
create or replace function public.browse_cards(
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
-- Room to count and sort a large collection in memory: at the default the
-- page's rows went through a temporary file on every call.
set work_mem = '24MB'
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
        or case when (select octet_length(p_search) = char_length(p_search)) then
          -- An all-ASCII search can only match ASCII letters, so folding case
          -- byte by byte ("C") finds the same cards at under half the cost of
          -- folding every card's text by the database's language rules.
          coalesce(c.front, '') collate "C" ilike '%' || p_search || '%'
          or coalesce(c.back, '') collate "C" ilike '%' || p_search || '%'
          or coalesce(c.cloze_text, '') collate "C" ilike '%' || p_search || '%'
          or coalesce(c.extra, '') collate "C" ilike '%' || p_search || '%'
        else
          coalesce(c.front, '') ilike '%' || p_search || '%'
          or coalesce(c.back, '') ilike '%' || p_search || '%'
          or coalesce(c.cloze_text, '') ilike '%' || p_search || '%'
          or coalesce(c.extra, '') ilike '%' || p_search || '%'
        end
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

revoke all on function public.browse_cards(uuid, uuid, text, text, integer, integer, text, text) from public, anon;
grant execute on function public.browse_cards(uuid, uuid, text, text, integer, integer, text, text) to authenticated, service_role;
