"use client";

import useSWR from "swr";
import { cacheKeys } from "@/lib/client-cache/keys";

export type CreateRecentDeck = { id: string; name: string; updatedAt: string };

/** Decks most recently worked on in Create, newest first (the sidebar's Recents). */
export function useCreateRecents() {
  return useSWR<{ decks: CreateRecentDeck[] }>(cacheKeys.createRecents);
}
