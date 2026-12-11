"use client";

import type { CreateRecentDeck } from "@deephaus/shared";
import { mutate } from "swr";
import { apiFetch } from "@/lib/api/fetch";
import { cacheKeys } from "@/lib/client-cache/keys";

type Recents = { decks: CreateRecentDeck[] };
type RecentChange = { edited: true } | { pinned: boolean };

/** Edits keep coming while someone types: the same deck is reported again only after this long. */
const REPEAT_MS = 60_000;
let reported: { deckId: string; at: number } | null = null;

/** Show a change to one deck in Recents at once, save it, then read the list again. */
async function changeRecent(deckId: string, change: RecentChange, show: Partial<CreateRecentDeck>) {
  await mutate<Recents | undefined>(
    cacheKeys.createRecents,
    async (current?: Recents) => {
      const res = await apiFetch(`/api/projects/${deckId}/recent`, {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(change),
      });
      if (!res.ok) throw new Error("Recents could not be saved");
      return current;
    },
    {
      optimisticData: (current?: Recents) =>
        current && {
          ...current,
          decks: current.decks.map((deck) => (deck.id === deckId ? { ...deck, ...show } : deck)),
        },
      populateCache: false,
      rollbackOnError: true,
    },
  );
}

/**
 * The person just asked for something in this deck, or edited it, in Create:
 * it goes to the top of Recents. Never call this for opening a deck, or for
 * work that carries on by itself.
 */
export function deckWorkedOn(deckId: string | null | undefined) {
  if (!deckId) return;
  const now = Date.now();
  // Still the last deck worked on, so it is already on top.
  if (reported?.deckId === deckId && now - reported.at < REPEAT_MS) return;
  const report = { deckId, at: now };
  reported = report;
  changeRecent(deckId, { edited: true }, { activeAt: new Date(now).toISOString() }).catch(() => {
    // A place in a list: the next edit tries again.
    if (reported === report) reported = null;
  });
}

/** Pin a deck above Recents, or put it back. Rejects when it couldn't be saved. */
export function pinDeck(deckId: string, pinned: boolean): Promise<void> {
  return changeRecent(deckId, { pinned }, { pinnedAt: pinned ? new Date().toISOString() : null });
}
