-- Subtags: Anki-style tag paths such as "Cardiology::Arrhythmia" now work as a
-- hierarchy wherever cards are chosen by tag.
--
-- Tags are still stored as full paths in cards.tags; nothing is rewritten.
-- What changes is matching: a tag filter now also takes the tag's subtags, so
-- "Cardiology" matches cards tagged "Cardiology" and "Cardiology::Arrhythmia"
-- (but not "Cardiology II"). That applies to the Cards page (browse_cards and
-- browse_card_scope, behind Select all and the bulk actions) and to exams
-- (exam_units). A filter on a tag without subtags matches exactly as before.
--
-- browse_tag_children is new: one level of the tag tree for the Cards page's
-- Tag filter, so a collection with tens of thousands of tags (an AnKing deck)
-- opens as a short list of top-level tags.
--
-- The three changed functions are their latest versions (20261217120000,
-- 20261212120000, 20261109130000) with only the tag condition changed. The
-- local replica (packages/local-db) matches the same way.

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
      and (
        p_tag is null
        or exists (
          select 1 from unnest(c.tags) as ct(tag)
          where ct.tag = p_tag or starts_with(ct.tag, p_tag || '::')
        )
      )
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

create or replace function public.browse_card_scope(
  p_user_id uuid,
  p_deck_id uuid,
  p_tag text,
  p_search text,
  p_state text
)
returns table (id uuid, deck_name text, sort_order integer, suspended boolean, tags text[])
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with suspended_cards as (
    select cr.card_id
    from public.card_reviews cr
    where cr.user_id = p_user_id and cr.suspended
    group by cr.card_id
  )
  select c.id, coalesce(p.deck_name, p.name), c.sort_order, (sc.card_id is not null), c.tags
  from public.projects p
  inner join public.sources s on s.project_id = p.id
  inner join public.generation_jobs gj on gj.source_id = s.id
  inner join public.cards c on c.job_id = gj.id
  left join suspended_cards sc on sc.card_id = c.id
  where p.user_id = p_user_id
    and (
      (select coalesce(auth.role(), 'service_role')) = 'service_role'
      or (select auth.uid()) = p_user_id
    )
    and (p_deck_id is null or p.id = p_deck_id)
    and (
      p_tag is null
      or exists (
        select 1 from unnest(c.tags) as ct(tag)
        where ct.tag = p_tag or starts_with(ct.tag, p_tag || '::')
      )
    )
    and (p_state is null or (sc.card_id is not null) = (p_state = 'suspended'))
    and (
      p_search is null
      or btrim(p_search) = ''
      or coalesce(c.front, '') ilike '%' || p_search || '%'
      or coalesce(c.back, '') ilike '%' || p_search || '%'
      or coalesce(c.cloze_text, '') ilike '%' || p_search || '%'
      or coalesce(c.extra, '') ilike '%' || p_search || '%'
    );
$$;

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
      select io.ord from (
        select distinct least(greatest(
          case when jsonb_typeof(r.rect->'ord') = 'number'
            then floor((r.rect->>'ord')::numeric)::int
            else 1
          end, 1), 9)::smallint as ord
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

revoke all on function public.browse_cards(uuid, uuid, text, text, integer, integer, text, text) from public, anon;
grant execute on function public.browse_cards(uuid, uuid, text, text, integer, integer, text, text) to authenticated, service_role;
revoke all on function public.browse_card_scope(uuid, uuid, text, text, text) from public, anon, authenticated;
revoke all on function public.exam_units(uuid, jsonb, timestamptz) from public, anon;
grant execute on function public.exam_units(uuid, jsonb, timestamptz) to authenticated, service_role;

-- One level of the user's tag tree: the tags directly under p_parent (the top
-- level when null), each with how many cards carry it or one of its subtags,
-- and whether it has subtags of its own. A path above a tag that isn't a tag
-- itself still appears, so "A::B" alone gives "A" at the top level. Sorted by
-- name; at most p_limit (capped at 1,000), with total_count saying how many
-- there are in all. Same caller check as browse_tag_options.
create or replace function public.browse_tag_children(
  p_user_id uuid,
  p_deck_id uuid default null,
  p_parent text default null,
  p_limit integer default 500
)
returns table (tag text, name text, cards bigint, has_children boolean, total_count bigint)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  -- Each card's tags are reduced to the names they give at this level first,
  -- so the count needs no distinct over every tag of every card: 2.0 s down
  -- to 0.8 s for the top level of a 32,000-card collection with AnKing tags.
  with parent as (
    select nullif(p_parent, '') as path
  ),
  per_card as (
    select x.name, x.deeper
    from public.projects p
    inner join public.sources s on s.project_id = p.id
    inner join public.generation_jobs gj on gj.source_id = s.id
    inner join public.cards c on c.job_id = gj.id
    cross join parent
    cross join lateral (
      select split_part(r.rest, '::', 1) as name, bool_or(strpos(r.rest, '::') > 0) as deeper
      from (
        select case when parent.path is null then t.tag
          else substr(t.tag, char_length(parent.path) + 3) end as rest
        from unnest(c.tags) as t(tag)
        where parent.path is null or starts_with(t.tag, parent.path || '::')
      ) r
      group by 1
    ) x
    where p.user_id = p_user_id
      and (
        (select coalesce(auth.role(), 'service_role')) = 'service_role'
        or (select auth.uid()) = p_user_id
      )
      and (p_deck_id is null or p.id = p_deck_id)
      and x.name <> ''
  ),
  grouped as (
    select per_card.name, count(*) as cards, bool_or(per_card.deeper) as has_children
    from per_card
    group by per_card.name
  )
  select
    case when parent.path is null then grouped.name else parent.path || '::' || grouped.name end,
    grouped.name,
    grouped.cards,
    grouped.has_children,
    count(*) over ()
  from grouped
  cross join parent
  order by lower(grouped.name), grouped.name
  limit least(greatest(p_limit, 0), 1000);
$$;

revoke all on function public.browse_tag_children(uuid, uuid, text, integer) from public, anon;
grant execute on function public.browse_tag_children(uuid, uuid, text, integer) to authenticated, service_role;
