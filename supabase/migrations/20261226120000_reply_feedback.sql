-- Thumbs up / thumbs down on the Create assistant's replies.
--
-- A rating is one more piece of adaptive-generation evidence, so it lives in
-- card_style_signals beside edits, deletions and typed instructions, and the
-- same learning pass reads it. The row's `after` holds
-- {rating: 'up' | 'down', reasons: text[], request, reply, cards: [...]}
-- (the cards that reply wrote or changed, as they were rated) and `note`
-- holds anything the person typed about it.
--
-- Additive only: the old check is widened, nothing else changes. Builds from
-- before this migration never write the new kind.

alter table public.card_style_signals
  drop constraint if exists card_style_signals_kind_check;

alter table public.card_style_signals
  add constraint card_style_signals_kind_check
  check (kind in ('edited', 'deleted', 'instruction', 'feedback'));
