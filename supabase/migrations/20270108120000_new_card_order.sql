-- The order new cards come up in.
--
-- Study takes a deck's unstudied cards lowest cards.sort_order first. Cards made
-- later used to go in front of the ones already waiting, and nothing let a
-- person move a card in that line.
--
--   user_study_settings.new_card_placement   where cards made later join the
--     line: 'end' (the new default) or 'start' (as before). A deck can set its
--     own in projects.settings (JSON, no schema change). Cards that exist keep
--     their place. See packages/shared/src/review-order.ts.
--   move_new_cards          puts chosen unstudied cards first or last in their decks
--   restore_card_positions  puts them back (undo)
--
-- powersync/sync-streams.yaml syncs the new column, and
-- packages/local-db/src/mutations/card-order.ts mirrors the move against SQLite.

alter table public.user_study_settings
  add column if not exists new_card_placement text not null default 'end'
    check (new_card_placement in ('end', 'start'));

-- Who may ask, for both functions: the signed-in person for their own cards, or
-- the service role (app tokens). They run as their owner because
-- card_study_gaps is not open to signed-in users, so they check ownership here.

create or replace function public.move_new_cards(
  p_user_id uuid,
  p_card_ids uuid[],
  p_first boolean
)
returns json
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_result json;
begin
  if not (
    coalesce(auth.role(), 'service_role') = 'service_role'
    or auth.uid() is not distinct from p_user_id
  ) then
    raise exception 'Not allowed' using errcode = '42501';
  end if;

  with schedules as (
    -- The gaps of each card that were studied. A suspended gap is still new.
    select
      cr.card_id,
      bit_or(case when cr.state <> 0 and cr.cloze_ord between 0 and 99
        then 1::bit(100) << cr.cloze_ord else 0::bit(100) end) as studied_mask,
      bool_and(cr.suspended) as suspended
    from public.card_reviews cr
    where cr.user_id = p_user_id and cr.card_id = any(p_card_ids)
    group by cr.card_id
  ),
  chosen as (
    select
      c.id,
      s.project_id,
      c.sort_order,
      g.gaps,
      g.gaps & ~coalesce(sc.studied_mask, 0::bit(100)) as new_mask,
      coalesce(sc.suspended, false) as suspended
    from public.cards c
    inner join public.generation_jobs gj on gj.id = c.job_id
    inner join public.sources s on s.id = gj.source_id
    inner join public.projects p on p.id = s.project_id
    left join schedules sc on sc.card_id = c.id
    cross join lateral (
      select public.card_study_gaps(c.type, c.cloze_text, c.occlusion_data) as gaps
    ) g
    where c.id = any(p_card_ids)
      and s.user_id = p_user_id
      and p.user_id = p_user_id
  ),
  unstudied as (
    select
      ch.*,
      row_number() over (partition by ch.project_id order by ch.sort_order, ch.id) as place,
      count(*) over (partition by ch.project_id) as places
    from chosen ch
    -- A cloze card with no blanks yet has nothing to study; it keeps its turn for later.
    where ch.new_mask <> 0::bit(100) or ch.gaps = 0::bit(100)
  ),
  edges as (
    select s.project_id, min(c.sort_order) as lowest, max(c.sort_order) as highest
    from public.cards c
    inner join public.generation_jobs gj on gj.id = c.job_id
    inner join public.sources s on s.id = gj.source_id
    where s.project_id in (select u.project_id from unstudied u)
    group by s.project_id
  ),
  moved as (
    update public.cards c
       set sort_order = case when p_first
             then e.lowest - u.places + u.place - 1
             else e.highest + u.place
           end,
           updated_at = now()
      from unstudied u
      inner join edges e on e.project_id = u.project_id
     where c.id = u.id
    returning c.id
  )
  select json_build_object(
    'moved', (select count(*) from moved),
    'suspended', (select count(*) from unstudied u where u.suspended),
    'studied', (select count(*) from chosen) - (select count(*) from unstudied),
    'previous', coalesce(
      (select json_agg(json_build_object('id', u.id, 'sort_order', u.sort_order)) from unstudied u),
      '[]'::json
    ),
    'decks', coalesce(
      (
        select json_agg(json_build_object('id', d.project_id, 'cards', d.cards, 'gaps', d.gaps))
        from (
          select u.project_id, count(*) as cards, sum(bit_count(u.new_mask)) as gaps
          from unstudied u
          where not u.suspended and u.new_mask <> 0::bit(100)
          group by u.project_id
        ) d
      ),
      '[]'::json
    )
  ) into v_result;
  return v_result;
end;
$$;

create or replace function public.restore_card_positions(
  p_user_id uuid,
  p_positions jsonb
)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_restored integer;
begin
  if not (
    coalesce(auth.role(), 'service_role') = 'service_role'
    or auth.uid() is not distinct from p_user_id
  ) then
    raise exception 'Not allowed' using errcode = '42501';
  end if;

  update public.cards c
     set sort_order = before.sort_order,
         updated_at = now()
    from jsonb_to_recordset(p_positions) as before(id uuid, sort_order integer),
         public.generation_jobs gj,
         public.sources s,
         public.projects p
   where c.id = before.id
     and gj.id = c.job_id
     and s.id = gj.source_id
     and p.id = s.project_id
     and s.user_id = p_user_id
     and p.user_id = p_user_id;
  get diagnostics v_restored = row_count;
  return v_restored;
end;
$$;

revoke all on function public.move_new_cards(uuid, uuid[], boolean) from public, anon;
revoke all on function public.restore_card_positions(uuid, jsonb) from public, anon;
grant execute on function public.move_new_cards(uuid, uuid[], boolean) to authenticated, service_role;
grant execute on function public.restore_card_positions(uuid, jsonb) to authenticated, service_role;
