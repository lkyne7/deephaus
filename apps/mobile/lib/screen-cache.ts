import AsyncStorage from "@react-native-async-storage/async-storage";
import { peekStoredSession } from "@/lib/auth-session";

/**
 * What Home, Decks and Exams showed last, kept per account so each opens on it
 * at once (after a restart too) while the fresh answer loads. The same idea as
 * the Insights cache, one entry on disk per key so saving one screen's data
 * never rewrites another's.
 *
 * The account is read from the device alone (`peekStoredSession`): waiting for
 * a token to renew over the network would be waiting for the very thing this
 * is here to hide. Another account never sees these: every entry is under its
 * owner's id, and signing out removes them all.
 */
const STORAGE_PREFIX = "@deephaus/screen-cache:";
/** Past this the screen is better off waiting for the real thing. */
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export const SCREEN_KEYS = {
  dashboardStats: "dashboard-stats",
  projects: "projects",
  exams: "exams",
  studyDecks: "study-decks",
} as const;

type Entry = { at: number; value: unknown };

/** Entries already read or written this launch, by storage name. */
const memory = new Map<string, Entry>();
/** Whose entries `memory` holds; a different account starts empty. */
let memoryUserId: string | null = null;

function storageName(userId: string, key: string): string {
  return `${STORAGE_PREFIX}${userId}:${key}`;
}

function fresh(entry: Entry | undefined, now: number): entry is Entry {
  return Boolean(entry) && now - entry!.at <= MAX_AGE_MS;
}

function switchAccount(userId: string): void {
  if (memoryUserId === userId) return;
  memory.clear();
  memoryUserId = userId;
}

/** The saved value if it is already in memory for this account (no waiting). */
export function peekScreen<T>(userId: string | null | undefined, key: string): T | undefined {
  if (!userId || memoryUserId !== userId) return undefined;
  const entry = memory.get(storageName(userId, key));
  return fresh(entry, Date.now()) ? (entry.value as T) : undefined;
}

/** The saved value for the account signed in on this device, from disk if needed. */
export async function readScreen<T>(key: string): Promise<T | undefined> {
  const userId = (await peekStoredSession())?.user?.id;
  if (!userId) return undefined;
  switchAccount(userId);
  const name = storageName(userId, key);
  const known = memory.get(name);
  if (known) return fresh(known, Date.now()) ? (known.value as T) : undefined;
  try {
    const raw = await AsyncStorage.getItem(name);
    if (!raw) return undefined;
    const entry = JSON.parse(raw) as Entry;
    if (typeof entry?.at !== "number" || !fresh(entry, Date.now())) return undefined;
    // A fresher answer may have been saved while this was reading.
    if (memoryUserId === userId && !memory.has(name)) memory.set(name, entry);
    return (memory.get(name)?.value ?? entry.value) as T;
  } catch {
    // A copy that can't be read is just a cold start.
    return undefined;
  }
}

/** Keep a fresh answer for next time. Never throws. */
export async function saveScreen(key: string, value: unknown): Promise<void> {
  try {
    const userId = (await peekStoredSession())?.user?.id;
    if (!userId) return;
    switchAccount(userId);
    const name = storageName(userId, key);
    const entry: Entry = { at: Date.now(), value };
    memory.set(name, entry);
    await AsyncStorage.setItem(name, JSON.stringify(entry));
  } catch {
    // Only a convenience: the screen loads as it always did.
  }
}

/** Forget every account's saved screens (on sign-out). */
export async function clearScreenCache(): Promise<void> {
  memory.clear();
  memoryUserId = null;
  try {
    const keys = (await AsyncStorage.getAllKeys()).filter((key) => key.startsWith(STORAGE_PREFIX));
    if (keys.length > 0) await AsyncStorage.multiRemove(keys);
  } catch {
    // Nothing more to do: the next account reads only its own entries anyway.
  }
}
