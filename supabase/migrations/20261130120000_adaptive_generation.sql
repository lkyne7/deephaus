-- Adaptive generation: card generation learns how each person likes their
-- flashcards and what each deck's cards look like.
--
--   user_study_settings.adaptive_generation
--       The on/off switch, on by default. Off stops both the learning (the
--       trigger below records nothing) and its use in prompts.
--
--   card_style_signals
--       The evidence. One row per card the person changed or removed, holding
--       the card as it was before they touched it and as they left it, plus
--       one row per instruction they typed for a generation run. Written by
--       the trigger on public.cards, because edits reach the database three
--       ways (the web API, the web app's offline replica and the phone, both
--       uploading straight to PostgREST) and only the database sees all of
--       them.
--
--   generation_style_profiles
--       What was learned: a few preference statements for the person (the row
--       with no project) and for each deck, written by the server from the
--       signals and fed to the card-writing prompts.
--
-- Additive only. Builds from before this migration never read the new tables
-- or the new column, and the server treats a database without them as "nothing
-- learned yet". Neither table syncs to devices.

alter table public.user_study_settings
  add column if not exists adaptive_generation boolean not null default true;

create table if not exists public.card_style_signals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  project_id uuid references public.projects (id) on delete cascade,
  -- The card the signal is about. Not a foreign key: a deleted card's signal
  -- outlives it.
  card_id uuid,
  kind text not null check (kind in ('edited', 'deleted', 'instruction')),
  -- Where the card came from: written by generation, or brought in from Anki,
  -- Quizlet or Community.
  origin text check (origin in ('generated', 'imported')),
  -- {type, front, back, cloze_text, extra}: the card before the person first
  -- changed it, and as they last left it (null once deleted).
  before jsonb,
  after jsonb,
  -- The typed instruction, for kind 'instruction'.
  note text check (note is null or char_length(note) <= 2000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- One signal per card: later edits of the same card update its row.
create unique index if not exists card_style_signals_card_idx
  on public.card_style_signals (card_id);
create index if not exists card_style_signals_user_idx
  on public.card_style_signals (user_id, updated_at desc);
create index if not exists card_style_signals_project_idx
  on public.card_style_signals (project_id);

alter table public.card_style_signals enable row level security;

create policy "Users manage own card style signals"
  on public.card_style_signals
  for all
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

grant select, insert, update, delete on table public.card_style_signals to authenticated;

create trigger prevent_deleted_account_writes
  before insert or update on public.card_style_signals
  for each row execute function private.prevent_deleted_account_writes();

create table if not exists public.generation_style_profiles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  -- Null for the person's own preferences; a deck's id for that deck's.
  project_id uuid references public.projects (id) on delete cascade,
  -- Preference statements for the card writer, most important first.
  guidance text[] not null default '{}',
  -- The newest signal already folded into the guidance, so the server can
  -- tell when enough has happened since to learn again.
  signals_through timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists generation_style_profiles_scope_idx
  on public.generation_style_profiles (user_id, project_id) nulls not distinct;

alter table public.generation_style_profiles enable row level security;

create policy "Users manage own generation style profiles"
  on public.generation_style_profiles
  for all
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

grant select, insert, update, delete on table public.generation_style_profiles to authenticated;

create trigger prevent_deleted_account_writes
  before insert or update on public.generation_style_profiles
  for each row execute function private.prevent_deleted_account_writes();

-- Records what a person does to a card they did not write.
--
-- An edit counts when the person made it: every editor, and every AI rewrite
-- the person asked for, sets user_edited in the same statement, while
-- background writers (a Community deck catching up with its publisher) leave
-- it alone. The first edit of an untouched card stores the card as it was;
-- later edits only move the "after" side, so an editor that autosaves every
-- few keystrokes still leaves one row with the true original.
--
-- A deletion counts when the card was written by generation, has not been
-- shaped by the person since (or already has a signal), and its run has
-- finished, so a run trimming or rolling back its own cards is not mistaken
-- for the person rejecting them.
--
-- Nothing is recorded for cascades (a deleted deck, source or account), for
-- image occlusion cards, for writes made on someone's behalf by the service
-- role, or for a person who has turned adaptive generation off.
create or replace function private.record_card_style_signal() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid;
  v_project uuid;
  v_origin text;
  v_job_status text;
  v_before jsonb;
  v_after jsonb;
begin
  if pg_trigger_depth() > 1 then
    return null;
  end if;
  if old.type = 'image-occlusion' or (tg_op = 'UPDATE' and new.type = 'image-occlusion') then
    return null;
  end if;
  if tg_op = 'UPDATE' and not new.user_edited then
    return null;
  end if;

  select p.user_id, p.id,
         case
           when s.type = 'apkg' or coalesce(s.raw_text, '') like 'Imported from %' then 'imported'
           else 'generated'
         end,
         j.status
    into v_owner, v_project, v_origin, v_job_status
  from public.generation_jobs j
  join public.sources s on s.id = j.source_id
  join public.projects p on p.id = s.project_id
  where j.id = old.job_id;

  if v_owner is null or v_owner is distinct from (select auth.uid()) then
    return null;
  end if;
  if not coalesce(
    (select u.adaptive_generation from public.user_study_settings u where u.user_id = v_owner),
    true
  ) then
    return null;
  end if;

  v_before := jsonb_build_object(
    'type', old.type, 'front', old.front, 'back', old.back,
    'cloze_text', old.cloze_text, 'extra', old.extra);

  if tg_op = 'UPDATE' then
    v_after := jsonb_build_object(
      'type', new.type, 'front', new.front, 'back', new.back,
      'cloze_text', new.cloze_text, 'extra', new.extra);
    if old.user_edited then
      update public.card_style_signals
         set after = v_after, project_id = v_project, updated_at = now()
       where card_id = old.id and kind = 'edited';
    else
      insert into public.card_style_signals (user_id, project_id, card_id, kind, origin, before, after)
      values (v_owner, v_project, old.id, 'edited', v_origin, v_before, v_after)
      on conflict (card_id) do update
        set after = excluded.after, project_id = excluded.project_id, updated_at = now();
    end if;
    return null;
  end if;

  update public.card_style_signals
     set kind = 'deleted', after = null, updated_at = now()
   where card_id = old.id and kind = 'edited';
  if not found
    and not old.user_edited
    and v_origin = 'generated'
    and v_job_status in ('ready', 'failed')
  then
    insert into public.card_style_signals (user_id, project_id, card_id, kind, origin, before)
    values (v_owner, v_project, old.id, 'deleted', v_origin, v_before)
    on conflict (card_id) do nothing;
  end if;
  return null;
end $$;

revoke all on function private.record_card_style_signal() from public;

drop trigger if exists record_card_style_edit on public.cards;
create trigger record_card_style_edit
  after update of type, front, back, cloze_text, extra on public.cards
  for each row
  when (
    old.type is distinct from new.type
    or old.front is distinct from new.front
    or old.back is distinct from new.back
    or old.cloze_text is distinct from new.cloze_text
    or old.extra is distinct from new.extra
  )
  execute function private.record_card_style_signal();

drop trigger if exists record_card_style_delete on public.cards;
create trigger record_card_style_delete
  after delete on public.cards
  for each row execute function private.record_card_style_signal();
