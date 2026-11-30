-- Shared decks, AI help: a suggestion keeps its AI check, so the deck's other
-- maintainers read it without paying for it again. A check is advice to the
-- maintainers and is shown to them only; the API strips it for authors.

alter table public.deck_suggestions
  add column if not exists ai_check jsonb,
  add column if not exists ai_checked_at timestamptz;
