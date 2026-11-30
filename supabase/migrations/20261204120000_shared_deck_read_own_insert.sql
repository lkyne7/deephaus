-- Publishing a deck inserts its row and reads it back in one statement. The
-- read check in can_read_publication() looks the row up again, and a query
-- inside the same statement can't see the row being inserted yet, so the
-- publisher was refused their own new deck. Check the row's own columns first.
drop policy if exists "People who may see a deck read it" on public.deck_publications;
create policy "People who may see a deck read it"
  on public.deck_publications for select
  using (
    publisher_id = (select auth.uid())
    or (visibility = 'public' and (select auth.uid()) is not null)
    or public.can_read_publication(id)
  );
