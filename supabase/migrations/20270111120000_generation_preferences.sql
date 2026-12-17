-- Card-generation preferences that belong to the learner, not one deck:
--   target_exam        the exam every deck is made for unless it names its own
--   card_region        units, drug names and spelling (us, canada, uk, australia)
--   new_deck_settings  the generation options a new deck starts with
-- Read and written through /api/generation-preferences, not synced by
-- PowerSync. Values are checked by the app; unknown ones read as unset, so no
-- check constraints that a new exam or region would have to migrate.
alter table public.user_study_settings
  add column if not exists target_exam text,
  add column if not exists card_region text,
  add column if not exists new_deck_settings jsonb;
