-- Shared decks, sharing: who can find a deck, learners by invitation,
-- discussions on cards and flags.
--
-- A deck is public (listed in Community), unlisted (anyone with its link),
-- for the publisher's university (people with a verified email there) or
-- private (people invited). Owners can ask that maintainers' own changes be
-- reviewed by a second maintainer.

alter table public.deck_publications
  add column if not exists visibility text not null default 'public',
  add column if not exists university_domain text,
  add column if not exists require_review boolean not null default false;

alter table public.deck_publications drop constraint if exists deck_publications_visibility_check;
alter table public.deck_publications
  add constraint deck_publications_visibility_check
  check (visibility in ('public', 'unlisted', 'university', 'private'));

alter table public.deck_publications drop constraint if exists deck_publications_university_domain_check;
alter table public.deck_publications
  add constraint deck_publications_university_domain_check
  check (visibility <> 'university' or university_domain is not null);

-- The deck's link, kept apart so only the people who run the deck read it.
create table if not exists public.deck_links (
  publication_id uuid primary key references public.deck_publications(id) on delete cascade,
  token text not null unique default (replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')),
  created_at timestamptz not null default now()
);

insert into public.deck_links (publication_id)
select id from public.deck_publications
on conflict (publication_id) do nothing;

alter table public.deck_links enable row level security;

-- A new listing gets its owner and its link.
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
  insert into public.deck_links (publication_id) values (new.id)
  on conflict (publication_id) do nothing;
  return new;
end;
$$;

create index if not exists idx_deck_publications_visibility on public.deck_publications(visibility);

-- Learners can be members too: people invited to a private deck.
alter table public.deck_members drop constraint if exists deck_members_role_check;
alter table public.deck_members
  add constraint deck_members_role_check check (role in ('owner', 'maintainer', 'learner'));

-- Maintainers are the owner and maintainers only, not invited learners.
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
      and m.role in ('owner', 'maintainer')
  );
$$;

-- Whether the signed-in user may see a deck: anyone for a public deck; its
-- publisher, members (invited ones too, so they can read what they're invited
-- to) and people who added it; and verified students for a university deck.
-- An unlisted deck reached by its link is opened by the server.
create or replace function public.can_read_publication(p_publication_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.deck_publications p
    where p.id = p_publication_id
      and auth.uid() is not null
      and (
        p.visibility = 'public'
        or p.publisher_id = auth.uid()
        or exists (
          select 1 from public.deck_members m
          where m.publication_id = p.id and m.user_id = auth.uid()
        )
        or exists (
          select 1 from public.deck_subscriptions s
          where s.publication_id = p.id and s.subscriber_id = auth.uid()
        )
        or (
          p.visibility = 'university'
          and exists (
            select 1 from public.user_profiles u
            where u.user_id = auth.uid()
              and u.university_email_verified_at is not null
              and lower(u.university_domain) = lower(p.university_domain)
          )
        )
      )
  );
$$;

revoke all on function public.can_read_publication(uuid) from public;
grant execute on function public.can_read_publication(uuid) to authenticated, service_role;

-- Reading a deck, its cards and its history follows who may see the deck.
drop policy if exists "Authenticated users read publications" on public.deck_publications;
create policy "People who may see a deck read it"
  on public.deck_publications for select
  using (public.can_read_publication(id));

drop policy if exists "Authenticated users read publication cards" on public.publication_cards;
create policy "People who may see a deck read its cards"
  on public.publication_cards for select
  using (public.can_read_publication(publication_id));

drop policy if exists "Authenticated users read deck changes" on public.deck_changes;
create policy "People who may see a deck read its changes"
  on public.deck_changes for select
  using (public.can_read_publication(publication_id));

drop policy if exists "Authenticated users read card revisions" on public.publication_card_revisions;
create policy "People who may see a deck read its card history"
  on public.publication_card_revisions for select
  using (public.can_read_publication(publication_id));

drop policy if exists "Authenticated users read publication ratings" on public.publication_ratings;
create policy "People who may see a deck read its ratings"
  on public.publication_ratings for select
  using (public.can_read_publication(publication_id));

drop policy if exists "Signed-in users read deck members" on public.deck_members;
create policy "People who may see a deck read its members"
  on public.deck_members for select
  using (
    public.can_read_publication(publication_id)
    and (
      (status = 'active' and role in ('owner', 'maintainer'))
      or user_id = auth.uid()
      or public.is_deck_maintainer(publication_id)
    )
  );

create policy "Maintainers read the deck's link"
  on public.deck_links for select
  using (public.is_deck_maintainer(publication_id));

grant select on public.deck_links to authenticated;
grant all on public.deck_links to service_role;

-- Discussions: about the deck, or about one of its cards.
create table if not exists public.deck_threads (
  id uuid primary key default gen_random_uuid(),
  publication_id uuid not null references public.deck_publications(id) on delete cascade,
  source_card_id uuid,
  author_id uuid references auth.users(id) on delete set null,
  title text not null check (char_length(title) between 1 and 200),
  status text not null default 'open' check (status in ('open', 'resolved')),
  resolved_by uuid references auth.users(id) on delete set null,
  resolved_at timestamptz,
  suggestion_id uuid references public.deck_suggestions(id) on delete set null,
  reply_count integer not null default 0 check (reply_count >= 0),
  last_activity_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create index if not exists idx_deck_threads_publication_activity
  on public.deck_threads(publication_id, status, last_activity_at desc);
create index if not exists idx_deck_threads_card on public.deck_threads(publication_id, source_card_id);

create table if not exists public.deck_thread_comments (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null references public.deck_threads(id) on delete cascade,
  author_id uuid references auth.users(id) on delete set null,
  body text not null check (char_length(body) between 1 and 4000),
  created_at timestamptz not null default now(),
  edited_at timestamptz
);

create index if not exists idx_deck_thread_comments_thread on public.deck_thread_comments(thread_id, created_at);

-- Flags: a learner says a card is wrong, unclear, a duplicate or outdated.
-- One open flag per person per card.
create table if not exists public.deck_flags (
  id uuid primary key default gen_random_uuid(),
  publication_id uuid not null references public.deck_publications(id) on delete cascade,
  source_card_id uuid not null,
  user_id uuid references auth.users(id) on delete cascade,
  reason text not null check (reason in ('wrong', 'unclear', 'duplicate', 'outdated', 'other')),
  note text check (note is null or char_length(note) between 1 and 1000),
  status text not null default 'open' check (status in ('open', 'resolved')),
  resolved_by uuid references auth.users(id) on delete set null,
  resolved_at timestamptz,
  created_at timestamptz not null default now()
);

create unique index if not exists deck_flags_one_open_per_person
  on public.deck_flags(publication_id, source_card_id, user_id) where status = 'open';
create index if not exists idx_deck_flags_open
  on public.deck_flags(publication_id, status, source_card_id);

alter table public.deck_threads enable row level security;
alter table public.deck_thread_comments enable row level security;
alter table public.deck_flags enable row level security;

create policy "People who may see a deck read its discussions"
  on public.deck_threads for select
  using (public.can_read_publication(publication_id));

create policy "People who may see a deck read its comments"
  on public.deck_thread_comments for select
  using (
    exists (
      select 1 from public.deck_threads t
      where t.id = deck_thread_comments.thread_id and public.can_read_publication(t.publication_id)
    )
  );

-- Flags are for the maintainers and the person who flagged.
create policy "Flaggers and maintainers read flags"
  on public.deck_flags for select
  using (user_id = auth.uid() or public.is_deck_maintainer(publication_id));

grant select on public.deck_threads, public.deck_thread_comments, public.deck_flags to authenticated;
grant all on public.deck_threads, public.deck_thread_comments, public.deck_flags to service_role;

-- How many people have shaped each deck: its maintainers, and everyone whose
-- change was published. For the Community listing; counts only.
create or replace function public.publication_contributor_counts(p_publication_ids uuid[])
returns table (publication_id uuid, maintainers integer, contributors integer)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id,
    (select count(*)::integer from public.deck_members m
      where m.publication_id = p.id and m.status = 'active' and m.role in ('owner', 'maintainer')),
    (select count(distinct a)::integer from (
      select c.author_id as a from public.deck_changes c where c.publication_id = p.id and c.author_id is not null
      union
      select m.user_id from public.deck_members m
        where m.publication_id = p.id and m.status = 'active' and m.role in ('owner', 'maintainer')
    ) people)
  from public.deck_publications p
  where p.id = any(p_publication_ids);
$$;

revoke all on function public.publication_contributor_counts(uuid[]) from public;
grant execute on function public.publication_contributor_counts(uuid[]) to authenticated, service_role;
