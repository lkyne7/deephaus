-- Shared decks, groundwork. A published deck becomes a living deck: its cards
-- keep their identity across publishes and are edited in place, every publish
-- is logged with what it changed, and each card keeps its history. A learner's
-- copy remembers what each linked card was last synced from, so an update can
-- change only the fields the learner didn't edit, and a card the learner
-- deleted stays deleted.
--
-- Additive. Existing listings and copies keep working: published cards without
-- a source id get one, and a link without a saved base is updated as before.

-- Every published card gets a stable id within its deck, and a revision number.
update public.publication_cards
set source_card_id = gen_random_uuid()
where source_card_id is null;

alter table public.publication_cards
  alter column source_card_id set not null,
  add column if not exists revision integer not null default 1,
  add column if not exists updated_at timestamptz not null default now();

alter table public.publication_cards
  drop constraint if exists publication_cards_revision_positive;
alter table public.publication_cards
  add constraint publication_cards_revision_positive check (revision >= 1);

drop index if exists public.idx_publication_cards_source;
create unique index if not exists publication_cards_publication_source_key
  on public.publication_cards(publication_id, source_card_id);

-- One row per publish, numbered by the publication's version after it.
create table if not exists public.deck_changes (
  id uuid primary key default gen_random_uuid(),
  publication_id uuid not null references public.deck_publications(id) on delete cascade,
  version integer not null,
  author_id uuid references auth.users(id) on delete set null,
  kind text not null default 'publish' check (kind in ('publish', 'revert')),
  summary text check (summary is null or char_length(summary) between 1 and 500),
  added integer not null default 0 check (added >= 0),
  edited integer not null default 0 check (edited >= 0),
  removed integer not null default 0 check (removed >= 0),
  created_at timestamptz not null default now(),
  unique (publication_id, version)
);

create index if not exists idx_deck_changes_publication_created
  on public.deck_changes(publication_id, created_at desc);

-- What each published card said after each change. A removal keeps the card's
-- last content, so it can be restored.
create table if not exists public.publication_card_revisions (
  id uuid primary key default gen_random_uuid(),
  publication_id uuid not null references public.deck_publications(id) on delete cascade,
  source_card_id uuid not null,
  revision integer not null check (revision >= 1),
  change_id uuid references public.deck_changes(id) on delete set null,
  op text not null check (op in ('add', 'edit', 'remove')),
  content jsonb not null,
  created_at timestamptz not null default now(),
  unique (publication_id, source_card_id, revision)
);

create index if not exists idx_publication_card_revisions_change
  on public.publication_card_revisions(change_id);

-- The listing as it stands today: one opening entry for decks already published.
insert into public.deck_changes (publication_id, version, author_id, added, created_at)
select p.id, p.version, p.publisher_id, p.card_count, p.content_updated_at
from public.deck_publications p
on conflict (publication_id, version) do nothing;

alter table public.deck_changes enable row level security;
alter table public.publication_card_revisions enable row level security;

-- Readable by whoever can read the listing; written by its publisher.
drop policy if exists "Authenticated users read deck changes" on public.deck_changes;
create policy "Authenticated users read deck changes"
  on public.deck_changes for select
  using (auth.uid() is not null);

drop policy if exists "Publishers write deck changes" on public.deck_changes;
create policy "Publishers write deck changes"
  on public.deck_changes for insert
  with check (
    exists (
      select 1 from public.deck_publications dp
      where dp.id = deck_changes.publication_id and dp.publisher_id = auth.uid()
    )
  );

drop policy if exists "Authenticated users read card revisions" on public.publication_card_revisions;
create policy "Authenticated users read card revisions"
  on public.publication_card_revisions for select
  using (auth.uid() is not null);

drop policy if exists "Publishers write card revisions" on public.publication_card_revisions;
create policy "Publishers write card revisions"
  on public.publication_card_revisions for insert
  with check (
    exists (
      select 1 from public.deck_publications dp
      where dp.id = publication_card_revisions.publication_id and dp.publisher_id = auth.uid()
    )
  );

grant select, insert on public.deck_changes to authenticated;
grant select, insert on public.publication_card_revisions to authenticated;
grant all on public.deck_changes, public.publication_card_revisions to service_role;

-- A learner's link remembers the published card it was last synced from
-- (`base`), so an update can tell the learner's own edits from the deck's, and
-- which fields the learner made their own.
alter table public.deck_subscription_cards
  add column if not exists base jsonb,
  add column if not exists base_revision integer,
  add column if not exists personal_fields text[] not null default '{}';

-- Deleting a card from a copy empties its link instead of removing it, so the
-- next update doesn't bring the card back.
alter table public.deck_subscription_cards
  alter column local_card_id drop not null;
alter table public.deck_subscription_cards
  drop constraint if exists deck_subscription_cards_local_card_id_fkey;
alter table public.deck_subscription_cards
  add constraint deck_subscription_cards_local_card_id_fkey
  foreign key (local_card_id) references public.cards(id) on delete set null;
