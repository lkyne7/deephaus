"use client";

import { useSearchParams } from "next/navigation";
import { CardBrowseView } from "@/components/card-browse-view";
import { CardsPageSkeleton } from "@/components/browse/cards-skeleton";
import { useDeckList } from "@/lib/client-cache/hooks/use-deck-list";
import { useRefreshForLink } from "@/lib/client-cache/hooks/use-refresh-for-link";

export function BrowseClientView() {
  const { data, isLoading, isValidating, mutate } = useDeckList();
  // Opening on a deck the list doesn't have yet would show every card instead.
  const awaitingDeck = useRefreshForLink(
    useSearchParams().get("deck") || null,
    data?.decks.map((deck) => deck.id),
    { isValidating, mutate },
  );

  if ((!data && isLoading) || awaitingDeck) {
    return <CardsPageSkeleton />;
  }

  return <CardBrowseView initialDecks={data?.decks ?? []} />;
}
