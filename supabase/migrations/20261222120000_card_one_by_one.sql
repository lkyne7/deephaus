-- One-by-one cloze cards, like the AnKing note types' "One by one" field: in
-- study, the asked deletions come back one at a time, top to bottom, instead
-- of all at once. Display only: each cN is still its own review unit.
--
-- PowerSync syncs `cards.*`, so clients that know the column pick it up and
-- older ones ignore it. browse_cards is left alone; the web hydrates the flag
-- for cloze cards after the RPC (apps/web/src/lib/browse/cards.ts).

alter table public.cards
  add column if not exists one_by_one boolean not null default false;
