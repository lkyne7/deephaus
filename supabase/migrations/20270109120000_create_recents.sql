-- The sidebar's Recents: when each deck was last worked on in Create, and
-- which decks are pinned.
--
-- Recents used to follow deck_conversations.updated_at, which moves whenever
-- the conversation is saved, and opening a deck saves it. last_active_at moves
-- only when the person asks for something or edits the deck in Create.
--
-- Additive only: existing builds never read the new table.

create table if not exists public.create_recents (
  project_id uuid primary key references public.projects(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  -- Null for a deck that was only ever pinned.
  last_active_at timestamptz,
  pinned_at timestamptz
);

create index if not exists create_recents_user_active_idx
  on public.create_recents (user_id, last_active_at desc nulls last);

alter table public.create_recents enable row level security;

create policy "Users manage recents for own decks"
  on public.create_recents for all
  using (user_id = (select auth.uid()))
  with check (
    user_id = (select auth.uid())
    and exists (
      select 1 from public.projects p
      where p.id = create_recents.project_id and p.user_id = (select auth.uid())
    )
  );

-- Revoked first: older Supabase projects grant everything on new public tables.
revoke all on table public.create_recents from public, anon, authenticated;
grant select, insert, update on table public.create_recents to authenticated;
grant select, insert, update, delete on table public.create_recents to service_role;

-- Decks already worked on: a conversation with messages, or a paid card run
-- (imported and hand-written cards sit under jobs that were never charged).
-- Timed by the last request that can be dated, not by the last save.
with runs as (
  select s.project_id, max(j.created_at) as at
  from public.generation_jobs j
  join public.sources s on s.id = j.source_id
  where j.credit_transaction_id is not null
  group by s.project_id
),
turns as (
  select project_id, max(created_at) as at
  from public.agent_turns
  group by project_id
),
chats as (
  select
    c.project_id,
    c.updated_at,
    (
      select to_timestamp(max((m ->> 'startedAt')::double precision) / 1000)
      from jsonb_array_elements(c.conversation -> 'messages') m
      where jsonb_typeof(m -> 'startedAt') = 'number'
    ) as at
  from public.deck_conversations c
  where jsonb_typeof(c.conversation -> 'messages') = 'array'
    and c.conversation -> 'messages' <> '[]'::jsonb
)
insert into public.create_recents (project_id, user_id, last_active_at)
select p.id, p.user_id, least(now(), coalesce(greatest(chats.at, runs.at, turns.at), chats.updated_at))
from public.projects p
left join chats on chats.project_id = p.id
left join runs on runs.project_id = p.id
left join turns on turns.project_id = p.id
where chats.project_id is not null or runs.project_id is not null or turns.project_id is not null
on conflict (project_id) do nothing;
