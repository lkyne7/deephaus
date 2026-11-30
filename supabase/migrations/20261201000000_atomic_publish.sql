-- Publish or republish a Community deck in one transaction.
--
-- A republish used to bump the listing's version, then delete every published
-- card and reinsert them in batches, each its own request. A follower syncing
-- in between recorded the new version against the old cards, or against a
-- partial list, and its missing linked cards were deleted with their reviews.
-- Here the listing row, its version, its card count and its cards all change
-- together, so a reader sees the deck before the publish or after it, never
-- half way.
--
-- Security invoker: the publisher's own row-level policies decide what it may
-- write, exactly as the separate requests did.
--
-- p_listing: the listing's words. A key that is present is applied (an empty
--   description or subject clears it); a key left out keeps the current value.
--   A blank title keeps the current one, or uses p_default_title on a first
--   publish.
-- p_cards: an array of {type, front, back, cloze_text, extra, occlusion_data,
--   tags, sort_order, source_card_id}, in deck order.
create or replace function public.publish_deck(
  p_project_id uuid,
  p_listing jsonb,
  p_default_title text,
  p_cards jsonb
)
returns public.deck_publications
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_publication public.deck_publications;
  v_count integer;
  v_now timestamptz := now();
  v_title text := nullif(btrim(coalesce(p_listing->>'title', '')), '');
begin
  if auth.uid() is null then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if p_cards is null or jsonb_typeof(p_cards) <> 'array' or jsonb_array_length(p_cards) = 0 then
    raise exception 'Publish a deck with at least one card' using errcode = '22023';
  end if;
  v_count := jsonb_array_length(p_cards);

  -- Locks the listing so two publishes of one deck can't interleave.
  select * into v_publication
  from public.deck_publications
  where source_project_id = p_project_id
  for update;

  if found then
    update public.deck_publications set
      title = coalesce(v_title, title),
      description = case
        when p_listing ? 'description' then nullif(btrim(coalesce(p_listing->>'description', '')), '')
        else description end,
      subject = case
        when p_listing ? 'subject' then nullif(coalesce(p_listing->>'subject', ''), '')
        else subject end,
      version = version + 1,
      card_count = v_count,
      updated_at = v_now,
      content_updated_at = v_now
    where id = v_publication.id
    returning * into v_publication;
  else
    insert into public.deck_publications (
      publisher_id, source_project_id, title, description, subject, card_count, content_updated_at
    ) values (
      auth.uid(),
      p_project_id,
      coalesce(v_title, nullif(btrim(coalesce(p_default_title, '')), ''), 'Untitled deck'),
      nullif(btrim(coalesce(p_listing->>'description', '')), ''),
      nullif(coalesce(p_listing->>'subject', ''), ''),
      v_count,
      v_now
    )
    returning * into v_publication;
  end if;

  if v_publication.id is null then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  delete from public.publication_cards where publication_id = v_publication.id;

  insert into public.publication_cards (
    publication_id, type, front, back, cloze_text, extra, occlusion_data, tags, sort_order, source_card_id
  )
  select
    v_publication.id,
    c.type,
    c.front,
    c.back,
    c.cloze_text,
    c.extra,
    c.occlusion_data,
    coalesce(c.tags, '{}'),
    coalesce(c.sort_order, 0),
    c.source_card_id
  from jsonb_to_recordset(p_cards) as c(
    type text,
    front text,
    back text,
    cloze_text text,
    extra text,
    occlusion_data jsonb,
    tags text[],
    sort_order integer,
    source_card_id uuid
  );

  return v_publication;
end;
$$;

revoke all on function public.publish_deck(uuid, jsonb, text, jsonb) from public, anon;
grant execute on function public.publish_deck(uuid, jsonb, text, jsonb) to authenticated, service_role;
