"use client";

import { useSyncExternalStore } from "react";
import { mutate } from "swr";
import { cacheKeys } from "@/lib/client-cache/keys";

/**
 * Decks whose assistant reply this page is following, so the sidebar's Recents
 * shows one as working the moment its message is sent, before the server's
 * list says so.
 */
const turns = new Map<string, string>();
const listeners = new Set<() => void>();
const NONE: ReadonlySet<string> = new Set();
let decks: ReadonlySet<string> = NONE;

/** After leaving a reply mid-way, the server has this long to be the one reporting it. */
const HANDOVER_MS = 5_000;

function changed() {
  decks = new Set(turns.values());
  for (const listener of listeners) listener();
}

export function replyStarted(turnId: string, deckId: string) {
  turns.set(turnId, deckId);
  changed();
}

/** The reply ended, or (`left`) this page stopped following one that carries on. */
export async function replyEnded(turnId: string, left: boolean) {
  if (left) await new Promise((resolve) => setTimeout(resolve, HANDOVER_MS));
  // The list is read again first, so the row goes straight to how the work ended.
  await mutate(cacheKeys.createRecents).catch(() => undefined);
  if (turns.delete(turnId)) changed();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useReplyingDecks(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, () => decks, () => NONE);
}
