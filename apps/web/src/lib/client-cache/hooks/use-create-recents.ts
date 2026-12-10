"use client";

import { cacheKeys } from "@/lib/client-cache/keys";
import { useSWRWithLastAnswer } from "@/lib/client-cache/last-answer";

export type CreateRecentDeck = { id: string; name: string; updatedAt: string };

/** Decks most recently worked on in Create, newest first (the sidebar's Recents). */
export function useCreateRecents() {
  return useSWRWithLastAnswer<{ decks: CreateRecentDeck[] }>(cacheKeys.createRecents);
}
