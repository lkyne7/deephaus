-- Cards can hold up to 99 cloze deletions ({{c1::}} ... {{c99::}}) and an
-- image up to 99 occlusion groups, as in Anki. Until now every path stopped at
-- 9: study only queued c1-c9 (an Anki note's c10 was imported but never
-- studied), and apply_card_review refused any higher gap.
--
-- A card's study gaps were a 32-bit integer mask (bits 0-30). They are now a
-- bit(100): bit n, counted from the right as in an integer, is set when the
-- card has gap n, so `1::bit(100) << n` is gap n's bit, exactly as `1 << n`
-- was. The rule itself is unchanged and still mirrored by
-- packages/local-db/src/queries/study.ts.
--
-- Cost: c1-c9 are still found with the same nine strpos() calls. The
-- two-digit gaps are only read (one regular-expression pass) from a text
-- that a cheap LIKE says may hold one, so ordinary decks pay one LIKE per
-- card more than before.
--
-- The int masks' functions are replaced by *_study_gaps (a function's result
-- type can't change in place) and dropped. Names, arguments and results of
-- everything the app calls are unchanged, so earlier builds keep working
-- (they just won't offer c10+ in their own editors).

-- Two-digit gaps (c10-c99) of a cloze text, either letter case. Called only
-- for a text that may hold one.
create or replace function public.cloze_two_digit_gaps(p_text text)
returns bit(100)
language sql
immutable
parallel safe
as $$
  select coalesce(bit_or(1::bit(100) << m[1]::int), 0::bit(100))
  from regexp_matches(p_text, '\{\{[cC]([1-9][0-9])::', 'g') as m;
$$;

-- Every {{cN::}} gap (N 1-99) of a cloze text. c1-c9 as before, without
-- sub-selects, so the planner inlines it into the calling query.
create or replace function public.cloze_study_gaps(p_text text)
returns bit(100)
language sql
immutable
parallel safe
as $$
  select (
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
    else 0 end
  )::bit(100)
  | case when p_text like '%{{c__::%' or p_text like '%{{C__::%'
      then public.cloze_two_digit_gaps(p_text)
      else 0::bit(100)
    end;
$$;

-- Each enabled occlusion region's gap (1-99); bit 0 when the card has no
-- enabled region and so studies as one plain card.
create or replace function public.occlusion_study_gaps(p_occlusion jsonb)
returns bit(100)
language sql
immutable
parallel safe
as $$
  select coalesce(nullif(bit_or(1::bit(100) << o.ord), 0::bit(100)), 1::bit(100))
  from (
    select least(greatest(
      case when jsonb_typeof(r.rect->'ord') = 'number'
        then floor((r.rect->>'ord')::numeric)::int
        else 1
      end, 1), 99) as ord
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

-- A card's study gaps. Only occlusion cards (and the rare two-digit cloze
-- text) cost a function call; the rest is inlined into the calling query.
create or replace function public.card_study_gaps(p_type text, p_cloze_text text, p_occlusion jsonb)
returns bit(100)
language sql
immutable
parallel safe
as $$
  select case
    when p_type = 'cloze' then public.cloze_study_gaps(p_cloze_text)
    when p_type = 'image-occlusion' then public.occlusion_study_gaps(p_occlusion)
    when p_type is null then 0::bit(100)
    else 1::bit(100)
  end;
$$;

revoke all on function public.cloze_two_digit_gaps(text) from public, anon, authenticated;
revoke all on function public.cloze_study_gaps(text) from public, anon, authenticated;
revoke all on function public.occlusion_study_gaps(jsonb) from public, anon, authenticated;
revoke all on function public.card_study_gaps(text, text, jsonb) from public, anon, authenticated;

-- Deck counts and the new-card queue, now on the 100-bit gaps.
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
      public.card_study_gaps(c.type, c.cloze_text, c.occlusion_data) as ord_mask,
      null::boolean as suspended,
      null::bit(100) as closed_bit,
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
      case when (cr.suspended or cr.state <> 0) and cr.cloze_ord between 0 and 99
        then 1::bit(100) << cr.cloze_ord else 0::bit(100) end,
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
      bit_or(f.ord_mask) as ord_mask,
      -- Suspended as a whole: it has schedules and all of them are suspended.
      coalesce(bool_or(f.suspended) and not bool_or(not f.suspended), false) as fully_suspended,
      coalesce(bit_or(f.closed_bit), 0::bit(100)) as closed_mask,
      count(*) filter (where f.is_due) as due_count,
      count(*) filter (where f.is_due and f.state in (1, 3)) as learning_due_count,
      count(*) filter (where f.is_due and f.state = 2) as review_due_count,
      coalesce(bit_or(case when f.ord between 0 and 99 then 1::bit(100) << f.ord else 0::bit(100) end)
        filter (where f.is_due and f.state = 2), 0::bit(100)) as review_due_bits,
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
      (pc.ord_mask & ~pc.closed_mask) <> 0::bit(100) and not pc.fully_suspended as is_new,
      -- A due review waits for another day when a different gap of its card
      -- was studied today. So the card still counts when nothing of it was
      -- studied, or only the very gap that is due.
      case
        when pc.review_due_count = 0 then false
        when pc.min_ord_today is null then true
        when pc.min_ord_today = pc.max_ord_today and pc.min_ord_today between 0 and 99
          then (pc.review_due_bits & (1::bit(100) << pc.min_ord_today)) <> 0::bit(100)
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
      public.card_study_gaps(c.type, c.cloze_text, c.occlusion_data) as ord_mask,
      null::boolean as suspended,
      null::bit(100) as closed_bit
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
      case when (cr.suspended or cr.state <> 0) and cr.cloze_ord between 0 and 99
        then 1::bit(100) << cr.cloze_ord else 0::bit(100) end
    from public.card_reviews cr
    where cr.user_id = p_user_id
  ),
  per_card as (
    select
      f.card_id,
      max(f.sort_order) as sort_order,
      bit_or(f.ord_mask) as ord_mask,
      coalesce(bool_or(f.suspended) and not bool_or(not f.suspended), false) as fully_suspended,
      coalesce(bit_or(f.closed_bit), 0::bit(100)) as closed_mask
    from facts f
    group by f.card_id
  ),
  fresh as materialized (
    select pc.card_id, pc.sort_order
    from per_card pc
    -- ord_mask is null for a schedule whose card is not in this deck.
    where pc.ord_mask is not null
      and not pc.fully_suspended
      and (pc.ord_mask & ~pc.closed_mask) <> 0::bit(100)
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

-- The integer-mask functions have no callers left.
drop function if exists public.card_study_ord_mask(text, text, jsonb);
drop function if exists public.cloze_study_ord_mask(text);
drop function if exists public.occlusion_study_ord_mask(jsonb);

-- Exams: units for every gap up to c99.
create or replace function public.exam_units(
  p_user_id uuid,
  p_selection jsonb,
  p_day_start timestamptz
)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  with spec as (
    select
      array(select jsonb_array_elements_text(
        case when jsonb_typeof(p_selection->'deck_ids') = 'array' then p_selection->'deck_ids' else '[]'::jsonb end
      ))::uuid[] as deck_ids,
      array(select jsonb_array_elements_text(
        case when jsonb_typeof(p_selection->'source_ids') = 'array' then p_selection->'source_ids' else '[]'::jsonb end
      ))::uuid[] as source_ids,
      array(select jsonb_array_elements_text(
        case when jsonb_typeof(p_selection->'chunk_ids') = 'array' then p_selection->'chunk_ids' else '[]'::jsonb end
      ))::uuid[] as chunk_ids,
      array(select jsonb_array_elements_text(
        case when jsonb_typeof(p_selection->'tags') = 'array' then p_selection->'tags' else '[]'::jsonb end
      ))::text[] as tags,
      array(select jsonb_array_elements_text(
        case when jsonb_typeof(p_selection->'card_ids') = 'array' then p_selection->'card_ids' else '[]'::jsonb end
      ))::uuid[] as card_ids
  ),
  picked as (
    select c.id, c.type, c.cloze_text, c.occlusion_data, c.sort_order, s.project_id
    from public.cards c
    inner join public.generation_jobs gj on gj.id = c.job_id
    inner join public.sources s on s.id = gj.source_id
    inner join public.projects p on p.id = s.project_id
    cross join spec
    where p.user_id = p_user_id
      and (
        (
          (
            cardinality(spec.deck_ids) > 0 or cardinality(spec.source_ids) > 0
            or cardinality(spec.chunk_ids) > 0 or cardinality(spec.tags) > 0
          )
          and (cardinality(spec.deck_ids) = 0 or s.project_id = any(spec.deck_ids))
          and (cardinality(spec.source_ids) = 0 or s.id = any(spec.source_ids))
          and (cardinality(spec.chunk_ids) = 0 or c.source_chunk_id = any(spec.chunk_ids))
          and (
            cardinality(spec.tags) = 0
            or exists (
              select 1
              from unnest(c.tags) as ct(tag)
              cross join unnest(spec.tags) as st(tag)
              where ct.tag = st.tag or starts_with(ct.tag, st.tag || '::')
            )
          )
        )
        or c.id = any(spec.card_ids)
      )
      and not exists (
        select 1 from public.card_reviews cr
        where cr.card_id = c.id and cr.user_id = p_user_id and cr.suspended
      )
  ),
  units as (
    select k.id as card_id, k.project_id, k.sort_order, o.ord
    from picked k
    cross join lateral (
      select n::smallint as ord
      from generate_series(1, 9) as n
      where k.type = 'cloze'
        and strpos(lower(coalesce(k.cloze_text, '')), '{{c' || n || '::') > 0
      union all
      -- Two-digit gaps (c10-c99), read in one pass of a text that can hold one.
      select distinct m[1]::smallint
      from regexp_matches(
        case when k.type = 'cloze'
          and (k.cloze_text like '%{{c__::%' or k.cloze_text like '%{{C__::%')
          then k.cloze_text else ''
        end,
        '\{\{[cC]([1-9][0-9])::', 'g') as m
      union all
      select io.ord from (
        select distinct least(greatest(
          case when jsonb_typeof(r.rect->'ord') = 'number'
            then floor((r.rect->>'ord')::numeric)::int
            else 1
          end, 1), 99)::smallint as ord
        from jsonb_array_elements(
          case when k.type = 'image-occlusion'
            and jsonb_typeof(k.occlusion_data->'rects') = 'array'
            then k.occlusion_data->'rects'
            else '[]'::jsonb
          end
        ) as r(rect)
        where jsonb_typeof(r.rect) = 'object'
          and r.rect->'enabled' is distinct from 'false'::jsonb
      ) io
      union all
      select 0::smallint
      where k.type <> 'cloze'
        and not exists (
          select 1
          from jsonb_array_elements(
            case when k.type = 'image-occlusion'
              and jsonb_typeof(k.occlusion_data->'rects') = 'array'
              then k.occlusion_data->'rects'
              else '[]'::jsonb
            end
          ) as r(rect)
          where jsonb_typeof(r.rect) = 'object'
            and r.rect->'enabled' is distinct from 'false'::jsonb
        )
    ) o
  ),
  today as (
    select l.card_id, l.cloze_ord, jsonb_agg(l.rating order by l.review) as ratings
    from public.review_logs l
    where l.user_id = p_user_id and l.review >= p_day_start and not l.undone
    group by l.card_id, l.cloze_ord
  )
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'card_id', u.card_id,
        'cloze_ord', u.ord,
        'project_id', u.project_id,
        'review', case when cr.card_id is null then null else jsonb_build_object(
          'due', cr.due,
          'stability', cr.stability,
          'stability_fast', cr.stability_fast,
          'difficulty', cr.difficulty,
          'elapsed_days', cr.elapsed_days,
          'scheduled_days', cr.scheduled_days,
          'reps', cr.reps,
          'lapses', cr.lapses,
          'state', cr.state,
          'last_review', cr.last_review,
          'learning_steps', cr.learning_steps,
          'fsrs_version', cr.fsrs_version
        ) end,
        'today', coalesce(t.ratings, '[]'::jsonb)
      )
      order by u.project_id, u.sort_order, u.card_id, u.ord
    ),
    '[]'::jsonb
  )
  from units u
  left join public.card_reviews cr
    on cr.card_id = u.card_id and cr.user_id = p_user_id and cr.cloze_ord = u.ord
  left join today t on t.card_id = u.card_id and t.cloze_ord = u.ord;
$$;

-- Reviews: accept a gap up to 99.
create or replace function public.apply_card_review(p_user_id uuid,p_card_id uuid,p_cloze_ord smallint,p_expected_version integer,p_mutation_id uuid,p_review jsonb,p_log jsonb,p_response jsonb)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
  current_row public.card_reviews%rowtype;
  prior_response jsonb;
  submitted_time timestamptz;
  raw_time timestamptz;
  effective_time timestamptz;
  receipt_time timestamptz;
  winner_time timestamptz;
  winner_id uuid;
  wins boolean;
  result jsonb;
  snapshot jsonb := coalesce(p_log->'next_state',p_review);
  log_context text := case when p_log->>'context' in ('study','exam','cram') then p_log->>'context' else 'study' end;
  log_exam_id uuid := case when p_log->>'exam_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then (p_log->>'exam_id')::uuid end;
  -- Nested so the cast only runs on a JSON number.
  log_response_ms integer := case when jsonb_typeof(p_log->'response_ms')='number' then
    case when (p_log->>'response_ms')::numeric between 0 and 3600000 then round((p_log->>'response_ms')::numeric)::integer end end;
begin
  if auth.role() <> 'service_role' and auth.uid() is distinct from p_user_id then raise exception 'Authentication required' using errcode='42501'; end if;
  if not exists(select 1 from public.cards c join public.generation_jobs g on g.id=c.job_id join public.sources s on s.id=g.source_id where c.id=p_card_id and s.user_id=p_user_id) then raise exception 'Card not found' using errcode='42501'; end if;
  if not private.launch_feature_enabled('review_reconciliation',p_user_id) then
    perform pg_advisory_xact_lock(hashtextextended(p_user_id::text||':'||p_card_id::text||':'||p_cloze_ord::text,0));
    -- A replay returns the stored response and must not rewrite recorded history.
    perform 1 from public.review_logs where id=p_mutation_id and user_id=p_user_id;
    if found then
      return public.apply_card_review_legacy(p_user_id,p_card_id,p_cloze_ord,p_expected_version,p_mutation_id,p_review,p_log,p_response);
    end if;
    select * into current_row from public.card_reviews where user_id=p_user_id and card_id=p_card_id and cloze_ord=p_cloze_ord;
    -- The device graded from the version the server still holds: apply it as is.
    -- Otherwise another device reviewed this card first, and the answer falls
    -- through to reconciliation below, which keeps both in history and lets
    -- the later answer set the schedule.
    if p_expected_version is null or coalesce(current_row.version,0)=p_expected_version then
    submitted_time := coalesce((p_log->>'review')::timestamptz,clock_timestamp());
    raw_time := coalesce((p_log->>'raw_review')::timestamptz,submitted_time);
    effective_time := least(submitted_time,clock_timestamp());
    -- "As is" stops at the server clock. An answer cannot have been given in
    -- the future, and a future last_review would outrank every later answer
    -- from a device whose clock is right. Move the answer to now and the due
    -- date back by the same amount, as reconciliation does below. The time
    -- the device reported stays in raw_review and the event's raw_answered_at.
    if submitted_time > effective_time then
      p_log := p_log || jsonb_build_object('review',effective_time);
      p_review := p_review || jsonb_build_object('last_review',effective_time);
      if isfinite(submitted_time) and p_review->>'due' is not null then
        p_review := p_review || jsonb_build_object('due',(p_review->>'due')::timestamptz+(effective_time-submitted_time));
      end if;
    end if;
    result := public.apply_card_review_legacy(p_user_id,p_card_id,p_cloze_ord,p_expected_version,p_mutation_id,p_review,p_log,p_response);
    -- Snapshot what the server actually applied, not the client's claim.
    select to_jsonb(r) into snapshot from public.card_reviews r where user_id=p_user_id and card_id=p_card_id and cloze_ord=p_cloze_ord;
    insert into public.review_events(id,user_id,kind,target_id,cloze_ord,raw_answered_at,answered_at,clock_adjusted,next_state,previous_state)
      values(p_mutation_id,p_user_id,'study',p_card_id,p_cloze_ord,raw_time,effective_time,raw_time<>effective_time,snapshot,to_jsonb(current_row))
      on conflict (id) do nothing;
    -- Every legacy review now has an event, so the row is no longer "newer than history".
    update public.card_reviews set winning_review_id=p_mutation_id where user_id=p_user_id and card_id=p_card_id and cloze_ord=p_cloze_ord;
    update public.review_logs set next_state=snapshot,previous_state=to_jsonb(current_row),raw_review=raw_time,
      context=log_context,exam_id=log_exam_id,response_ms=log_response_ms where id=p_mutation_id and user_id=p_user_id;
    return result;
    end if;
  end if;
  if p_expected_version is null or p_expected_version < 0 or p_mutation_id is null or p_cloze_ord is null or p_cloze_ord < 0 or p_cloze_ord > 99 or coalesce((p_log->>'rating')::int,0) not between 1 and 4 then raise exception 'Invalid review' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text||':'||p_card_id::text||':'||p_cloze_ord::text,0));
  select * into current_row from public.card_reviews where user_id=p_user_id and card_id=p_card_id and cloze_ord=p_cloze_ord for update;
  select response_payload into prior_response from public.review_logs where id=p_mutation_id and user_id=p_user_id and card_id=p_card_id and cloze_ord=p_cloze_ord;
  if found then
    if current_row.winning_review_id=p_mutation_id and prior_response->>'reconciliation'='authoritative' then return prior_response; end if;
    return prior_response || jsonb_build_object('next_state',to_jsonb(current_row),'state',coalesce(current_row.state,0),'due',current_row.due,'scheduled_days',coalesce(current_row.scheduled_days,0),'winning_review_id',current_row.winning_review_id,'reconciliation',case when current_row.winning_review_id=p_mutation_id then 'authoritative' else 'history_only' end);
  end if;
  submitted_time := (p_log->>'review')::timestamptz;
  raw_time := coalesce((p_log->>'raw_review')::timestamptz,submitted_time);
  if raw_time is null or not isfinite(raw_time) or submitted_time is null or not isfinite(submitted_time) then raise exception 'Invalid answer time' using errcode='22023'; end if;
  effective_time := least(submitted_time,clock_timestamp());
  p_log := p_log || jsonb_build_object('review',effective_time);
  snapshot := jsonb_set(snapshot,'{last_review}',to_jsonb(effective_time));
  if submitted_time <> effective_time then snapshot := jsonb_set(snapshot,'{due}',to_jsonb((snapshot->>'due')::timestamptz+(effective_time-submitted_time))); end if;
  perform private.validate_review_schedule(snapshot);
  perform private.validate_review_schedule(p_log||'{"reps":0,"lapses":0}'::jsonb);
  select answered_at,id into winner_time,winner_id from public.review_events where user_id=p_user_id and kind='study' and target_id=p_card_id and cloze_ord=p_cloze_ord and not undone order by answered_at desc,id desc limit 1;
  winner_time := greatest(winner_time,current_row.last_review,'-infinity'::timestamptz);
  winner_id := coalesce(winner_id,'00000000-0000-0000-0000-000000000000'::uuid);
  wins := (effective_time,p_mutation_id) > (winner_time,winner_id);
  insert into public.review_events(id,user_id,kind,target_id,cloze_ord,raw_answered_at,answered_at,clock_adjusted,next_state,previous_state)
    values(p_mutation_id,p_user_id,'study',p_card_id,p_cloze_ord,raw_time,effective_time,raw_time<>effective_time,snapshot,to_jsonb(current_row)) returning received_at into receipt_time;
  result := coalesce(p_response,'{}'::jsonb)||jsonb_build_object('next_state',snapshot,'due',snapshot->>'due','review_id',p_mutation_id,'reconciliation',case when wins then 'authoritative' else 'history_only' end,'answered_at',effective_time,'raw_answered_at',raw_time,'received_at',receipt_time,'winning_review_id',case when wins then p_mutation_id else current_row.winning_review_id end,'clock_adjusted',raw_time<>effective_time);
  if wins then
    result := public.apply_card_review_legacy(p_user_id,p_card_id,p_cloze_ord,coalesce(current_row.version,0),p_mutation_id,snapshot,p_log,result);
    update public.card_reviews set winning_review_id=p_mutation_id where user_id=p_user_id and card_id=p_card_id and cloze_ord=p_cloze_ord;
    update public.review_logs set next_state=snapshot,previous_state=to_jsonb(current_row),raw_review=raw_time,
      context=log_context,exam_id=log_exam_id,response_ms=log_response_ms where id=p_mutation_id and user_id=p_user_id;
  else
    result := result||jsonb_build_object('next_state',to_jsonb(current_row),'state',current_row.state,'due',current_row.due,'scheduled_days',current_row.scheduled_days);
    insert into public.review_logs(id,card_id,user_id,cloze_ord,rating,state,due,stability,difficulty,elapsed_days,last_elapsed_days,scheduled_days,review,response_payload,base_version,next_state,previous_state,raw_review,context,exam_id,response_ms)
    values(p_mutation_id,p_card_id,p_user_id,p_cloze_ord,(p_log->>'rating')::smallint,(p_log->>'state')::smallint,(p_log->>'due')::timestamptz,(p_log->>'stability')::float8,(p_log->>'difficulty')::float8,(p_log->>'elapsed_days')::float8,(p_log->>'last_elapsed_days')::float8,(p_log->>'scheduled_days')::float8,effective_time,result,p_expected_version,snapshot,to_jsonb(current_row),raw_time,log_context,log_exam_id,log_response_ms);
  end if;
  return result;
end $$;
