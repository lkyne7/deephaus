-- The wording a past review was answered against.
--
-- A review is recorded against a card id, and a card's text can be edited
-- afterwards. Without the old text, nothing can later say what the student was
-- actually asked, so a memory model that reads card text would pair old
-- answers with new wording. This table keeps each wording a card had while it
-- was being reviewed:
--
--   card_content_versions
--       One row each time the text of a reviewed card changes, holding the
--       text as it was ({type, front, back, cloze_text, extra}) and when it
--       stopped being the card's. A review at time t saw the earliest version
--       replaced after t, or the card as it stands if there is none.
--
-- Written by a trigger on public.cards, because edits reach the database three
-- ways (the web API, the web app's offline replica and the phone) and only the
-- database sees all of them. A card nobody has reviewed is not recorded: no
-- answer ever depended on its old wording. Image occlusion masks are not kept.
--
-- Additive only. No app reads this table and it does not sync to devices.

create table if not exists public.card_content_versions (
  id uuid primary key default gen_random_uuid(),
  card_id uuid not null references public.cards (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  content jsonb not null,
  replaced_at timestamptz not null default now()
);

create index if not exists card_content_versions_card_idx
  on public.card_content_versions (card_id, replaced_at);
create index if not exists card_content_versions_user_idx
  on public.card_content_versions (user_id);

alter table public.card_content_versions enable row level security;

-- Readable by its owner; written only by the trigger below.
create policy "Users read own card content versions"
  on public.card_content_versions
  for select
  using ((select auth.uid()) = user_id);

revoke all on table public.card_content_versions from anon, authenticated;
grant select on table public.card_content_versions to authenticated;

create or replace function private.record_card_content_version() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid;
begin
  -- Only a wording somebody answered is worth keeping.
  if not exists (select 1 from public.review_logs l where l.card_id = old.id) then
    return null;
  end if;

  select p.user_id
    into v_owner
  from public.generation_jobs j
  join public.sources s on s.id = j.source_id
  join public.projects p on p.id = s.project_id
  where j.id = old.job_id;
  if v_owner is null then
    return null;
  end if;

  insert into public.card_content_versions (card_id, user_id, content, replaced_at)
  values (
    old.id,
    v_owner,
    jsonb_build_object(
      'type', old.type, 'front', old.front, 'back', old.back,
      'cloze_text', old.cloze_text, 'extra', old.extra),
    -- An edit made offline carries the time it was made; one stamped in the
    -- future, or not stamped at all, is taken as made now.
    case
      when new.updated_at is distinct from old.updated_at and new.updated_at <= now()
        then new.updated_at
      else now()
    end
  );
  return null;
end $$;

revoke all on function private.record_card_content_version() from public;

drop trigger if exists record_card_content_version on public.cards;
create trigger record_card_content_version
  after update of type, front, back, cloze_text, extra on public.cards
  for each row
  when (
    old.type is distinct from new.type
    or old.front is distinct from new.front
    or old.back is distinct from new.back
    or old.cloze_text is distinct from new.cloze_text
    or old.extra is distinct from new.extra
  )
  execute function private.record_card_content_version();
