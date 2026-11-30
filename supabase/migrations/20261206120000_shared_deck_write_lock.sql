-- Shared decks: one change at a time. A publish, an accepted suggestion, a
-- revert or an AI fix reads the deck, writes its cards over several requests,
-- then bumps the version. Two of them at once both wrote the same version, so
-- followers who synced after the first never saw the second, and its history
-- row hit the (publication_id, version) unique key.
--
-- A writer claims the deck before it reads and releases it when done. A claim
-- lapses on its own after p_ttl_seconds, so a writer that dies mid-change
-- doesn't block the deck for good. Both functions run as the caller, so only
-- someone who may update the deck (its publisher, or the service role) can
-- claim it.

alter table public.deck_publications
  add column if not exists write_lock uuid,
  add column if not exists write_locked_at timestamptz;

-- true: claimed. false: someone else holds it. null: no such deck, or the
-- caller can't see it (the caller's own read then reports that).
create or replace function public.claim_deck_write(
  p_publication_id uuid,
  p_token uuid,
  p_ttl_seconds integer default 360
)
returns boolean
language plpgsql
security invoker
set search_path = public
as $$
begin
  update public.deck_publications
     set write_lock = p_token,
         write_locked_at = now()
   where id = p_publication_id
     and (
       write_lock is null
       or write_lock = p_token
       or write_locked_at < now() - make_interval(secs => p_ttl_seconds)
     );
  if found then
    return true;
  end if;
  if exists (select 1 from public.deck_publications where id = p_publication_id) then
    return false;
  end if;
  return null;
end;
$$;

create or replace function public.release_deck_write(p_publication_id uuid, p_token uuid)
returns void
language sql
security invoker
set search_path = public
as $$
  update public.deck_publications
     set write_lock = null,
         write_locked_at = null
   where id = p_publication_id
     and write_lock = p_token;
$$;

revoke all on function public.claim_deck_write(uuid, uuid, integer) from public, anon;
revoke all on function public.release_deck_write(uuid, uuid) from public, anon;
grant execute on function public.claim_deck_write(uuid, uuid, integer) to authenticated, service_role;
grant execute on function public.release_deck_write(uuid, uuid) to authenticated, service_role;
