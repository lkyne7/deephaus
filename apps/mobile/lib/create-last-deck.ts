import AsyncStorage from "@react-native-async-storage/async-storage";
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
