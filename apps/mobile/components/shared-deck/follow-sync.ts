import { fetchWithDeadline } from "@deephaus/shared";
import { useFocusEffect } from "expo-router";
import { useCallback } from "react";
import { loadStoredSession } from "@/lib/auth-session";
import { API_BASE_URL } from "@/lib/config";
import { markPowerSyncServerWrite } from "@/lib/powersync";
import { useOnline } from "@/lib/use-online";

/** A screen regains focus on every return to it; one ask per deck in this long is enough. */
const ASK_EVERY_MS = 2 * 60_000;
const lastAsked = new Map<string, number>();

/** Ask the server to bring this followed copy up to date, if the shared deck has moved on. */
async function syncFollowedDeck(deckId: string): Promise<void> {
  const session = await loadStoredSession();
  const token = session && (session.expires_at ?? 0) * 1000 > Date.now() ? session.access_token : null;
  if (!token) return;
  const response = await fetchWithDeadline(
    `${API_BASE_URL.replace(/\/$/, "")}/api/decks/${encodeURIComponent(deckId)}/sync-subscription`,
    { method: "POST", headers: { Authorization: `Bearer ${token}` } },
  );
  if (!response.ok) return;
  const result = (await response.json().catch(() => null)) as { synced?: boolean } | null;
  // As after any server write: local writes wait until the changed cards have synced down.
  if (result?.synced) markPowerSyncServerWrite();
}

/**
 * Catch a followed copy up with its shared deck when its screen gains focus.
 * The server updates every copy after each change, but a copy it missed (a
 * change read mid-write, an update that failed) was only caught up when its
 * owner opened the deck on the web. The cards themselves arrive through sync.
 * Does nothing offline; a failure waits for the next ask.
 */
export function useFollowSync(deckId: string | null | undefined, following: boolean): void {
  const online = useOnline();
  useFocusEffect(
    useCallback(() => {
      if (!online || !following || !deckId) return;
      const now = Date.now();
      if (now - (lastAsked.get(deckId) ?? 0) < ASK_EVERY_MS) return;
      lastAsked.set(deckId, now);
      void syncFollowedDeck(deckId).catch(() => undefined);
    }, [online, following, deckId]),
  );
}
