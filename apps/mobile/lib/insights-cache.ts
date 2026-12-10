import AsyncStorage from "@react-native-async-storage/async-storage";
import { peekStoredSession } from "@/lib/auth-session";

/**
 * The last answers Insights showed, kept per account so the page opens on
 * them while fresh ones load, even after the app restarts. Keys name what was
 * asked ("stats:all", "heatmap:2026", "leaderboard:week:reviews"...).
 *
 * Everything lives in memory once read; the copy on disk is only for the next
 * launch. Another account never sees these: each account has its own entry,
 * and signing out removes them.
 */
const STORAGE_PREFIX = "@deephaus/insights-cache:";

type Store = { userId: string; entries: Record<string, unknown> };

let store: Store | null = null;
let opening: Promise<Store | null> | null = null;

async function openStore(): Promise<Store | null> {
  // From the device alone: a token being renewed over the network must not
  // hold up answers that are already saved here.
  const session = await peekStoredSession();
  const userId = session?.user?.id;
  if (!userId) return null;
  if (store?.userId === userId) return store;
  if (!opening) {
    opening = (async () => {
      let entries: Record<string, unknown> = {};
      try {
        const raw = await AsyncStorage.getItem(STORAGE_PREFIX + userId);
        const parsed = raw ? (JSON.parse(raw) as unknown) : null;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          entries = parsed as Record<string, unknown>;
        }
      } catch {
        // A copy that can't be read is just a cold start.
      }
      // Written while this was reading: keep both, the newer answers win.
      if (store?.userId === userId) entries = { ...entries, ...store.entries };
      store = { userId, entries };
      return store;
    })().finally(() => {
      opening = null;
    });
  }
  const opened = await opening;
  return opened?.userId === userId ? opened : openStore();
}

/** The saved answer, if it's already in memory (no waiting). */
export function peekInsights<T>(key: string): T | undefined {
  return store?.entries[key] as T | undefined;
}

/** The saved answer for this account, reading the copy on disk if needed. */
export async function readInsights<T>(key: string): Promise<T | undefined> {
  const opened = await openStore();
  return opened?.entries[key] as T | undefined;
}

/** Keep a fresh answer for next time. */
export async function saveInsights(key: string, value: unknown): Promise<void> {
  const opened = await openStore();
  if (!opened) return;
  opened.entries[key] = value;
  await AsyncStorage.setItem(STORAGE_PREFIX + opened.userId, JSON.stringify(opened.entries)).catch(
    () => undefined,
  );
}

/** Forget every account's saved answers (on sign-out, when the session is already gone). */
export async function clearInsights(): Promise<void> {
  store = null;
  try {
    const keys = (await AsyncStorage.getAllKeys()).filter((key) => key.startsWith(STORAGE_PREFIX));
    if (keys.length > 0) await AsyncStorage.multiRemove(keys);
  } catch {
    // Nothing more to do: the next account reads only its own entry anyway.
  }
}
