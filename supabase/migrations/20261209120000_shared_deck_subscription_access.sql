-- Shared decks: adding a deck needs the right to see it.
--
-- A subscription is one of the things that lets someone read a deck (see
-- can_read_publication). The policies for writing one only checked that the
-- row was the writer's own, so anyone signed in could insert a subscription
-- to a private or unlisted deck they knew the id of, and then read it.
--
-- can_read_publication() looks at the rows as they were when the statement
-- began: a row being inserted doesn't count for itself, and an update that
-- points a subscription at another deck is checked against that deck. An
-- unlisted deck added by its link is written by the server, as before.

drop policy if exists "Subscribers manage own subscriptions" on public.deck_subscriptions;
create policy "Subscribers manage own subscriptions"
  on public.deck_subscriptions for insert
  with check (
    auth.uid() = subscriber_id
    and public.can_read_publication(publication_id)
  );

drop policy if exists "Subscribers update own subscriptions" on public.deck_subscriptions;
create policy "Subscribers update own subscriptions"
  on public.deck_subscriptions for update
  using (auth.uid() = subscriber_id)
  with check (
    auth.uid() = subscriber_id
    and public.can_read_publication(publication_id)
  );

-- The contributor counts run as their owner and take any deck id. Supabase
-- lets anon call every new function, so say who may.
revoke all on function public.publication_contributor_counts(uuid[]) from public, anon;
grant execute on function public.publication_contributor_counts(uuid[]) to authenticated, service_role;
