"use client";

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

/**
 * After signing out or deleting the account: drop what the service worker
 * cached for it. Those pages are rendered with the account's name, email and
 * decks, and were otherwise served to the next person on this browser whenever
 * the network was unavailable. App code and assets stay cached. Never throws.
 */
export async function clearAccountCaches(): Promise<void> {
  try {
    if (!("caches" in globalThis)) return;
    const names = await globalThis.caches.keys();
    await Promise.all(names.filter(isAccountCache).map((name) => globalThis.caches.delete(name)));
  } catch {
    // Cache Storage can be unavailable (private windows); nothing was cached then.
  }
}
