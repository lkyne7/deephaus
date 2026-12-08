-- Generation that keeps going when the person leaves the app.
--
-- 1. Create assistant turns are saved as they run (agent_turns + their
--    events), so a turn no longer stops when the page closes, the phone goes
--    to the background or the connection drops: any client can pick the reply
--    back up from where it got to.
-- 2. A card run over several sources is chained on the server
--    (generation_jobs.queued_source_ids / next_job_id) instead of by the page
--    that started it, so the later sources still run once it has closed.
--
-- Additive only: existing builds never read the new tables or columns.

create table if not exists public.agent_turns (
  -- The client makes the id, so it knows the turn before any reply arrives.
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  message text not null default '',
  status text not null default 'running'
    check (status in ('running', 'done', 'error', 'stopped')),
  last_seq integer not null default 0,
  cancel_requested_at timestamptz,
  created_at timestamptz not null default now(),
  -- Bumped while the turn runs; a running turn that stops being bumped was cut off.
  updated_at timestamptz not null default now()
);

create index if not exists agent_turns_project_created_idx
  on public.agent_turns (project_id, created_at desc);
create index if not exists agent_turns_user_created_idx
  on public.agent_turns (user_id, created_at);

-- Events are written a batch at a time: each row holds events first_seq..last_seq in order.
create table if not exists public.agent_turn_events (
  turn_id uuid not null references public.agent_turns(id) on delete cascade,
  first_seq integer not null,
  last_seq integer not null,
  events jsonb not null,
  primary key (turn_id, first_seq)
);

alter table public.agent_turns enable row level security;
alter table public.agent_turn_events enable row level security;

create policy "Users read own agent turns"
  on public.agent_turns for select
  using (user_id = (select auth.uid()));

create policy "Users ask own agent turns to stop"
  on public.agent_turns for update
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

create policy "Users read events of own agent turns"
  on public.agent_turn_events for select
  using (
    exists (
      select 1 from public.agent_turns t
      where t.id = agent_turn_events.turn_id and t.user_id = (select auth.uid())
    )
  );

-- Turns and their events are written by the server with the service role;
-- people only read them and ask a turn to stop.
-- Revoked first: projects created with Supabase's older defaults grant every
-- privilege on new public tables (see study_reminders). RLS policies do not
-- grant table access either (see anki_export_job_explicit_grants).
revoke all on table public.agent_turns, public.agent_turn_events from public, anon, authenticated;
grant select on table public.agent_turns to authenticated;
grant update (cancel_requested_at) on table public.agent_turns to authenticated;
grant select on table public.agent_turn_events to authenticated;
grant select, insert, update, delete on table public.agent_turns, public.agent_turn_events to service_role;

-- Server-side chaining of a card run over several sources.
-- Nullable, no defaults: a catalog-only change. Wait briefly for the lock, not for good.
set local lock_timeout = '5s';
alter table public.generation_jobs
  add column if not exists run_id uuid,
  -- Sources still to run after this job, in order, with the settings they run with.
  add column if not exists queued_source_ids uuid[],
  add column if not exists queued_settings jsonb,
  -- The job the server started for the next source once this one finished.
  add column if not exists next_job_id uuid,
  -- Why the next source didn't start (the usage limit, too many runs going).
  add column if not exists chain_error text;
