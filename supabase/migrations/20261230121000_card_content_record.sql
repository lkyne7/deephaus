-- What is known about the content of each card, in one place, for memory
-- modelling. The cards table already holds the content itself (text, type,
-- tags, images, the source passage). Two things were missing:
--
--   card_anki_notes
--       The Anki note a card was imported from: its guid, which is the same
--       in every copy of a shared deck, and the name of its note type. The
--       import used to drop both, and with them the only way to tell that two
--       people are studying the same AnKing card once either has edited it.
--       Written by the importer; server-side only, not synced to devices.
--
--   private.card_content
--       One row per card, derived on read: a fingerprint of its wording (equal
--       for identical cards, whoever owns them), its size, how many blanks it
--       has, what media it carries, and where it came from. Nothing is stored
--       and nothing runs when a card is written, so imports and edits cost
--       what they did before. private.card_content_hash gives the same
--       fingerprint for an earlier wording kept in card_content_versions.
--
-- Additive only. No app reads either object.

create table if not exists public.card_anki_notes (
  card_id uuid primary key references public.cards (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  guid text not null check (char_length(guid) between 1 and 200),
  note_type text check (note_type is null or char_length(note_type) <= 300),
  created_at timestamptz not null default now()
);

create index if not exists card_anki_notes_guid_idx on public.card_anki_notes (guid);
create index if not exists card_anki_notes_user_idx on public.card_anki_notes (user_id);

alter table public.card_anki_notes enable row level security;

create policy "Users read own card Anki notes"
  on public.card_anki_notes
  for select
  using ((select auth.uid()) = user_id);

-- An import run as the signed-in person records the notes of its own cards.
create policy "Users record Anki notes for own cards"
  on public.card_anki_notes
  for insert
  with check (
    (select auth.uid()) = user_id
    and exists (
      select 1
      from public.cards c
      join public.generation_jobs j on j.id = c.job_id
      join public.sources s on s.id = j.source_id
      where c.id = card_id and s.user_id = (select auth.uid())
    )
  );

revoke all on table public.card_anki_notes from anon, authenticated;
grant select, insert on table public.card_anki_notes to authenticated;

create trigger prevent_deleted_account_writes
  before insert or update on public.card_anki_notes
  for each row execute function private.prevent_deleted_account_writes();

-- A fingerprint of a card's wording. Runs of whitespace count as one space, so
-- a card re-saved with different spacing is still the same card. Not the
-- change detector Explain uses (card_explanations.content_hash), which also
-- covers the source quote and is computed on devices.
create or replace function private.card_content_hash(
  p_type text, p_front text, p_back text, p_cloze_text text, p_extra text
) returns text
language sql immutable parallel safe set search_path = '' as $$
  select encode(
    sha256(convert_to(
      coalesce(p_type, '')
        || chr(31) || btrim(regexp_replace(coalesce(p_front, ''), '\s+', ' ', 'g'))
        || chr(31) || btrim(regexp_replace(coalesce(p_back, ''), '\s+', ' ', 'g'))
        || chr(31) || btrim(regexp_replace(coalesce(p_cloze_text, ''), '\s+', ' ', 'g'))
        || chr(31) || btrim(regexp_replace(coalesce(p_extra, ''), '\s+', ' ', 'g')),
      'UTF8')),
    'hex')
$$;

revoke all on function private.card_content_hash(text, text, text, text, text) from public;

create or replace view private.card_content as
select
  c.id as card_id,
  s.user_id,
  s.project_id,
  private.card_content_hash(c.type, c.front, c.back, c.cloze_text, c.extra) as content_hash,
  c.type,
  c.tags,
  char_length(coalesce(c.front, '')) as front_chars,
  char_length(coalesce(c.back, '')) as back_chars,
  char_length(coalesce(c.cloze_text, '')) as cloze_chars,
  char_length(coalesce(c.extra, '')) as extra_chars,
  -- Separately studied parts: numbered blanks, or occlusion masks.
  case
    when c.type = 'cloze' then (
      select count(distinct m[1])
      from regexp_matches(coalesce(c.cloze_text, ''), '\{\{c(\d+)::', 'g') as m
    )::integer
    when c.type = 'image-occlusion' then
      coalesce(jsonb_array_length(
        case when jsonb_typeof(c.occlusion_data -> 'rects') = 'array' then c.occlusion_data -> 'rects' end
      ), 0)
    else 1
  end as study_parts,
  (c.type = 'image-occlusion'
    or concat_ws(' ', c.front, c.back, c.cloze_text, c.extra) ~* '<img\M|!\[[^\]]*\]\(') as has_image,
  concat_ws(' ', c.front, c.back, c.cloze_text, c.extra) ~* '<audio\M|\[sound:' as has_audio,
  concat_ws(' ', c.front, c.back, c.cloze_text, c.extra) ~ '\$[^$\n]+\$|\\\(|\\\[' as has_maths,
  c.one_by_one,
  c.user_edited,
  -- Where the card came from.
  s.type as source_type,
  c.source_chunk_id,
  c.source_quote is not null as has_source_quote,
  a.guid as anki_guid,
  a.note_type as anki_note_type,
  -- The published card a followed deck's copy was made from.
  l.source_card_id as shared_source_card_id,
  c.created_at,
  c.updated_at
from public.cards c
join public.generation_jobs j on j.id = c.job_id
join public.sources s on s.id = j.source_id
left join public.card_anki_notes a on a.card_id = c.id
left join public.deck_subscription_cards l on l.local_card_id = c.id;

revoke all on private.card_content from public, anon, authenticated;
