-- Shared decks, collaboration: maintainers, suggestions and an inbox.
--
-- Anyone who added a deck can suggest changes to it. The deck's owner and
-- maintainers review them; accepting one publishes it like any other change.
-- A maintainer's own changes are suggestions accepted as they are made, so
-- every change goes through one path and lands in the deck's history.
--
-- Writes go through the API, which checks roles and runs with the service
-- role; these tables are readable by the people they concern.

-- The people who keep a deck up. Learners are everyone who added it.
create table if not exists public.deck_members (
  publication_id uuid not null references public.deck_publications(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('owner', 'maintainer')),
  status text not null default 'active' check (status in ('invited', 'active')),
  invited_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (publication_id, user_id)
);

create index if not exists idx_deck_members_user on public.deck_members(user_id);

-- Every published deck has its publisher as owner, from now on and already.
insert into public.deck_members (publication_id, user_id, role)
select id, publisher_id, 'owner' from public.deck_publications
on conflict (publication_id, user_id) do nothing;

create or replace function public.add_deck_owner()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.deck_members (publication_id, user_id, role)
  values (new.id, new.publisher_id, 'owner')
  on conflict (publication_id, user_id) do update set role = 'owner', status = 'active';
  return new;
end;
$$;

revoke all on function public.add_deck_owner() from public;

drop trigger if exists deck_publications_add_owner on public.deck_publications;
create trigger deck_publications_add_owner
  after insert on public.deck_publications
  for each row execute function public.add_deck_owner();

-- True when the signed-in user owns or maintains the deck.
create or replace function public.is_deck_maintainer(p_publication_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.deck_members m
    where m.publication_id = p_publication_id
      and m.user_id = auth.uid()
      and m.status = 'active'
  );
$$;

revoke all on function public.is_deck_maintainer(uuid) from public;
grant execute on function public.is_deck_maintainer(uuid) to authenticated, service_role;

-- A proposed change to a deck: one or more card edits, additions or removals.
create table if not exists public.deck_suggestions (
  id uuid primary key default gen_random_uuid(),
  publication_id uuid not null references public.deck_publications(id) on delete cascade,
  author_id uuid references auth.users(id) on delete set null,
  status text not null default 'open'
    check (status in ('open', 'changes_requested', 'accepted', 'rejected', 'withdrawn')),
  note text check (note is null or char_length(note) between 1 and 1000),
  -- The deck's version when the suggestion was made.
  base_version integer not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  resolved_by uuid references auth.users(id) on delete set null,
  resolved_at timestamptz,
  resolution_note text check (resolution_note is null or char_length(resolution_note) between 1 and 1000),
  change_id uuid references public.deck_changes(id) on delete set null
);

create index if not exists idx_deck_suggestions_publication_status
  on public.deck_suggestions(publication_id, status, created_at desc);
create index if not exists idx_deck_suggestions_author
  on public.deck_suggestions(author_id, created_at desc);

create table if not exists public.deck_suggestion_items (
  id uuid primary key default gen_random_uuid(),
  suggestion_id uuid not null references public.deck_suggestions(id) on delete cascade,
  op text not null check (op in ('edit', 'add', 'remove')),
  -- The published card changed or removed; for an addition, set once accepted.
  source_card_id uuid,
  -- The suggester's own card, so an accepted addition links to it.
  local_card_id uuid,
  kind text not null default 'other'
    check (kind in ('content_error', 'adds_detail', 'clearer_wording', 'typo', 'duplicate', 'other')),
  reason text check (reason is null or char_length(reason) between 1 and 1000),
  source_url text check (source_url is null or char_length(source_url) between 1 and 500),
  -- What the published card said when suggested (null for an addition), and
  -- what the suggester wants it to say (null for a removal).
  base jsonb,
  base_revision integer,
  proposed jsonb,
  sort_order integer not null default 0,
  check ((op = 'add') = (base is null)),
  check ((op = 'remove') = (proposed is null)),
  check (op = 'add' or source_card_id is not null)
);

create index if not exists idx_deck_suggestion_items_suggestion
  on public.deck_suggestion_items(suggestion_id, sort_order);

-- The change a publish made because of a suggestion.
alter table public.deck_changes
  add column if not exists suggestion_id uuid references public.deck_suggestions(id) on delete set null;

-- A person's inbox.
create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in (
    'suggestion_received', 'suggestion_accepted', 'suggestion_rejected', 'changes_requested',
    'deck_updated', 'member_invited', 'member_joined', 'mention', 'discussion_reply'
  )),
  publication_id uuid references public.deck_publications(id) on delete cascade,
  suggestion_id uuid references public.deck_suggestions(id) on delete cascade,
  change_id uuid references public.deck_changes(id) on delete set null,
  actor_id uuid references auth.users(id) on delete set null,
  data jsonb not null default '{}'::jsonb,
  read_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists idx_notifications_user_created on public.notifications(user_id, created_at desc);
create index if not exists idx_notifications_user_unread on public.notifications(user_id) where read_at is null;

alter table public.deck_members enable row level security;
alter table public.deck_suggestions enable row level security;
alter table public.deck_suggestion_items enable row level security;
alter table public.notifications enable row level security;

drop policy if exists "Signed-in users read deck members" on public.deck_members;
create policy "Signed-in users read deck members"
  on public.deck_members for select
  using (auth.uid() is not null and (status = 'active' or user_id = auth.uid() or public.is_deck_maintainer(publication_id)));

drop policy if exists "Authors and maintainers read suggestions" on public.deck_suggestions;
create policy "Authors and maintainers read suggestions"
  on public.deck_suggestions for select
  using (author_id = auth.uid() or public.is_deck_maintainer(publication_id));

drop policy if exists "Authors and maintainers read suggestion items" on public.deck_suggestion_items;
create policy "Authors and maintainers read suggestion items"
  on public.deck_suggestion_items for select
  using (
    exists (
      select 1 from public.deck_suggestions s
      where s.id = deck_suggestion_items.suggestion_id
        and (s.author_id = auth.uid() or public.is_deck_maintainer(s.publication_id))
    )
  );

drop policy if exists "Users read own notifications" on public.notifications;
create policy "Users read own notifications"
  on public.notifications for select
  using (user_id = auth.uid());

drop policy if exists "Users mark own notifications read" on public.notifications;
create policy "Users mark own notifications read"
  on public.notifications for update
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

grant select on public.deck_members, public.deck_suggestions, public.deck_suggestion_items to authenticated;
grant select, update (read_at) on public.notifications to authenticated;
grant all on public.deck_members, public.deck_suggestions, public.deck_suggestion_items, public.notifications
  to service_role;
