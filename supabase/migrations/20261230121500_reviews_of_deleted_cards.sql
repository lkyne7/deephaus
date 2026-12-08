-- Study history that outlives its card.
--
-- review_logs rows belong to a card and go when it goes: deleting a card, its
-- source or its whole deck removed every answer ever given to it. For memory
-- modelling those answers are still what happened, so they are now kept, and
-- only they: the card's text, images, tags, source passage and earlier
-- wordings are deleted exactly as before.
--
--   private.deleted_card_reviews
--       One row per review of a card that was later deleted: the review log as
--       it stood (as JSON, so a column added to review_logs later needs no
--       change here), without the stored reply to the app. Read one back as a
--       review_logs row with
--         jsonb_populate_record(null::public.review_logs, log)
--
--   private.deleted_cards
--       One row per deleted card that had been reviewed, holding nothing a
--       person could read: the fingerprint of its last wording, its type, the
--       import or generation run it came from, and the Anki note or shared
--       deck card it was a copy of.
--
-- Both are written by triggers, because a deletion reaches the database three
-- ways: a delete of the card (the web app), a cascade from its deck or source,
-- and a device that deletes the card's review logs itself before the card.
-- Only the database sees all of them.
--
-- Deleting an account keeps nothing: neither table is written while an account
-- is being deleted, and what they already hold for that person goes with it.
--
-- Nothing a person sees changes. Review counts, streaks and charts still drop
-- the reviews of a deleted card, as they did. Server-side only, not synced to
-- devices, and no app reads either table.

create table if not exists private.deleted_card_reviews (
  id uuid primary key,
  card_id uuid not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  review timestamptz not null,
  log jsonb not null,
  deleted_at timestamptz not null default now()
);

create index if not exists deleted_card_reviews_user_idx
  on private.deleted_card_reviews (user_id, review);
create index if not exists deleted_card_reviews_card_idx
  on private.deleted_card_reviews (card_id);

create table if not exists private.deleted_cards (
  card_id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  job_id uuid,
  type text,
  content_hash text not null,
  anki_guid text,
  anki_note_type text,
  shared_source_card_id uuid,
  card_created_at timestamptz,
  deleted_at timestamptz not null default now()
);

create index if not exists deleted_cards_user_idx on private.deleted_cards (user_id);

alter table private.deleted_card_reviews enable row level security;
alter table private.deleted_cards enable row level security;
revoke all on table private.deleted_card_reviews from public, anon, authenticated;
revoke all on table private.deleted_cards from public, anon, authenticated;

-- One call per delete statement, not per row: a deck's cascade deletes each
-- card's logs in one statement.
create or replace function private.keep_reviews_of_deleted_cards() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into private.deleted_card_reviews (id, card_id, user_id, review, log)
  select d.id, d.card_id, d.user_id, d.review, to_jsonb(d) - 'response_payload'
  from deleted_review_logs d
  -- An account being deleted keeps nothing. Its user row is already gone when
  -- the cascade gets here, and its deletion request is on file before that.
  where exists (select 1 from auth.users u where u.id = d.user_id)
    and not exists (
      select 1 from public.account_deletion_requests r where r.user_id = d.user_id
    )
  -- A card brought back under the same id and deleted again.
  on conflict (id) do nothing;
  return null;
end $$;

revoke all on function private.keep_reviews_of_deleted_cards() from public;

drop trigger if exists keep_reviews_of_deleted_cards on public.review_logs;
create trigger keep_reviews_of_deleted_cards
  after delete on public.review_logs
  referencing old table as deleted_review_logs
  for each statement
  execute function private.keep_reviews_of_deleted_cards();

create or replace function private.record_deleted_card() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid;
begin
  -- Whoever reviewed it: the logs are still here when the card is deleted
  -- directly or by a cascade, and already kept when a device removed them first.
  select l.user_id into v_owner
  from public.review_logs l where l.card_id = old.id limit 1;
  if v_owner is null then
    select k.user_id into v_owner
    from private.deleted_card_reviews k where k.card_id = old.id limit 1;
  end if;

  -- Never reviewed, or the account itself is being deleted: nothing to record.
  if v_owner is null
     or not exists (select 1 from auth.users u where u.id = v_owner)
     or exists (
       select 1 from public.account_deletion_requests r where r.user_id = v_owner
     ) then
    return old;
  end if;

  insert into private.deleted_cards (
    card_id, user_id, job_id, type, content_hash,
    anki_guid, anki_note_type, shared_source_card_id, card_created_at
  )
  select
    old.id, v_owner, old.job_id, old.type,
    private.card_content_hash(old.type, old.front, old.back, old.cloze_text, old.extra),
    n.guid, n.note_type, s.source_card_id, old.created_at
  from (select 1) one
  left join public.card_anki_notes n on n.card_id = old.id
  left join public.deck_subscription_cards s on s.local_card_id = old.id
  on conflict (card_id) do update set
    user_id = excluded.user_id,
    job_id = excluded.job_id,
    type = excluded.type,
    content_hash = excluded.content_hash,
    anki_guid = excluded.anki_guid,
    anki_note_type = excluded.anki_note_type,
    shared_source_card_id = excluded.shared_source_card_id,
    card_created_at = excluded.card_created_at,
    deleted_at = now();
  return old;
end $$;

revoke all on function private.record_deleted_card() from public;

drop trigger if exists record_deleted_card on public.cards;
create trigger record_deleted_card
  before delete on public.cards
  for each row
  execute function private.record_deleted_card();
