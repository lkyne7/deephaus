"use client";

import { useSyncExternalStore } from "react";

/**
 * The composer's message text, held outside React state. Keeping it in the
 * Create page's state re-rendered the whole page, card list included, on every
 * keystroke; now only the composer subscribes to the text, and the page hears
 * only when the box goes from empty to not empty (for Send and suggestions).
 */
export type DraftStore = {
  get: () => string;
  set: (next: string) => void;
  subscribe: (listener: () => void) => () => void;
};

export function createDraftStore(initial: string, onHasTextChange?: (hasText: boolean) => void): DraftStore {
  let text = initial;
  let hasText = initial.trim().length > 0;
  const listeners = new Set<() => void>();
  return {
    get: () => text,
    set: (next) => {
      if (next === text) return;
      text = next;
      for (const listener of listeners) listener();
      const nextHasText = next.trim().length > 0;
      if (nextHasText !== hasText) {
        hasText = nextHasText;
        onHasTextChange?.(hasText);
      }
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** The current draft text; re-renders the caller when it changes. */
export function useDraftText(store: DraftStore): string {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}
