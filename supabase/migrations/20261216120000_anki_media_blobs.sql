-- Anki import media stored once per distinct file.
--
-- A row says "this file is in the card-media bucket". The path follows from
-- the row: `<owner_id>/anki/sha256/<key>` for a user's own copy, and
-- `shared/<key>` when owner_id is null (files from decks that are already
-- public, added by us). An import looks its files up here and uploads only
-- the ones that are missing.
create table public.anki_media_blobs (
  owner_id uuid references auth.users (id) on delete cascade,
  key text not null check (key ~ '^[0-9a-f]{64}\.[a-z0-9]{2,5}$'),
  size_bytes bigint not null check (size_bytes > 0),
  created_at timestamptz not null default now()
);

create unique index anki_media_blobs_owner_key
  on public.anki_media_blobs (owner_id, key)
  where owner_id is not null;

create unique index anki_media_blobs_shared_key
  on public.anki_media_blobs (key)
  where owner_id is null;

-- Only the server reads or writes this table.
alter table public.anki_media_blobs enable row level security;
revoke all on table public.anki_media_blobs from public, anon, authenticated;

-- Which of these keys are already stored for this owner, or shared.
create or replace function public.lookup_anki_media(p_owner uuid, p_keys text[])
returns table (key text, shared boolean)
language sql
stable
security definer
set search_path = public
as $$
  select b.key, true
  from public.anki_media_blobs b
  where b.owner_id is null and b.key = any (p_keys)
  union all
  select b.key, false
  from public.anki_media_blobs b
  where p_owner is not null and b.owner_id = p_owner and b.key = any (p_keys);
$$;

-- Record stored files. p_owner null records shared files.
create or replace function public.record_anki_media(p_owner uuid, p_keys text[], p_sizes bigint[])
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.anki_media_blobs (owner_id, key, size_bytes)
  select p_owner, u.key, u.size_bytes
  from unnest(p_keys, p_sizes) as u (key, size_bytes)
  on conflict do nothing;
$$;

revoke all on function public.lookup_anki_media(uuid, text[]) from public, anon, authenticated;
revoke all on function public.record_anki_media(uuid, text[], bigint[]) from public, anon, authenticated;
grant execute on function public.lookup_anki_media(uuid, text[]) to service_role;
grant execute on function public.record_anki_media(uuid, text[], bigint[]) to service_role;
