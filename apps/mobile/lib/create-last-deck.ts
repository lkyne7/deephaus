import AsyncStorage from "@react-native-async-storage/async-storage";
import { useSyncExternalStore } from "react";
import type { CreateDeck } from "@/lib/create-runs";

/** The deck last open on Create, so going back there picks up where you were, as on the web. */
const KEY = "dh-create-last-deck";

export async function readLastCreateDeck(): Promise<CreateDeck | null> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    const value = raw ? (JSON.parse(raw) as Partial<CreateDeck>) : null;
    return value && typeof value.id === "string" ? { id: value.id, title: value.title || "Deck" } : null;
  } catch {
    return null;
  }
}

export function rememberCreateDeck(deck: CreateDeck) {
  void AsyncStorage.setItem(KEY, JSON.stringify(deck)).catch(() => undefined);
}

export function forgetCreateDeck() {
  void AsyncStorage.removeItem(KEY).catch(() => undefined);
}

// The deck on Create's page right now, for the sidebar: its results are on
// screen there. Null on a new deck, unlike the deck to come back to above.
let openDeckId: string | null = null;
const listeners = new Set<() => void>();

export function setOpenCreateDeck(id: string | null) {
  if (openDeckId === id) return;
  openDeckId = id;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useOpenCreateDeck(): string | null {
  return useSyncExternalStore(subscribe, () => openDeckId);
}
