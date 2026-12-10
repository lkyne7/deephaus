"use client";

import { getDesktopBridge } from "@deephaus/shared";
import { clearLastAnswers } from "@/lib/client-cache/last-answer";

/** Runtime caches the service worker fills with one account's pages and data (names from @serwist/next). */
const ACCOUNT_CACHES = new Set([
  "pages",
  "pages-rsc",
  "pages-rsc-prefetch",
  "next-data",
  "apis",
  "others",
  "cross-origin",
]);
/** Card images and audio saved for offline study, one cache per account (lib/offline/media.ts). */
const MEDIA_CACHE_PREFIX = "deephaus-media-";

export function isAccountCache(name: string): boolean {
  return ACCOUNT_CACHES.has(name) || name.startsWith(MEDIA_CACHE_PREFIX);
}

/** The list of an account's card images and audio kept for offline study (lib/offline/media-manifest.ts). */
const MEDIA_MANIFEST_PREFIX = "deephaus-media-manifest-";

async function deleteCaches(wanted: (name: string) => boolean): Promise<void> {
  try {
    if (!("caches" in globalThis)) return;
    const names = await globalThis.caches.keys();
    await Promise.all(names.filter(wanted).map((name) => globalThis.caches.delete(name)));
  } catch {
    // Cache Storage can be unavailable (private windows); nothing was cached then.
  }
}

/** The lists name every image on the account's cards, so they go with the files. */
async function deleteMediaManifests(): Promise<void> {
  try {
    if (!("indexedDB" in globalThis) || typeof indexedDB.databases !== "function") return;
    const databases = await indexedDB.databases();
    for (const { name } of databases) {
      if (name?.startsWith(MEDIA_MANIFEST_PREFIX)) indexedDB.deleteDatabase(name);
    }
  } catch {
    // Left behind; the next download pass for that account rewrites it.
  }
}

/**
 * After signing out or deleting the account: drop what the service worker
 * cached for it. Those pages are rendered with the account's name, email and
 * decks, and were otherwise served to the next person on this browser whenever
 * the network was unavailable. App code and assets stay cached. Never throws.
 */
export async function clearAccountCaches(): Promise<void> {
  clearLastAnswers();
  // The Dock or taskbar badge is the account's due count; nothing signed out updates it.
  getDesktopBridge()?.setBadgeCount(0);
  await Promise.all([deleteCaches(isAccountCache), deleteMediaManifests()]);
}

/**
 * When a different account signs in without the last one having signed out
 * (its sign-in ran out, or was ended elsewhere): drop the pages saved for the
 * last account, which carry its name and email and would be shown offline over
 * the new account's cards. Each account's downloaded media is its own and
 * stays, so signing back in does not download it all again. Never throws.
 */
export async function clearAccountPageCaches(): Promise<void> {
  clearLastAnswers();
  await deleteCaches((name) => ACCOUNT_CACHES.has(name));
}
