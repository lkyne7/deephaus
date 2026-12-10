"use client";

import { cacheKeys } from "@/lib/client-cache/keys";
import { useSWRWithLastAnswer } from "@/lib/client-cache/last-answer";

export function useDeckList() {
  return useSWRWithLastAnswer<{ decks: Array<{ id: string; name: string }> }>(cacheKeys.deckList);
}
