import type { PrecacheEntry, SerwistGlobalConfig } from "serwist";
import { defaultCache, PAGES_CACHE_NAME } from "@serwist/next/worker";
import { ExpirationPlugin, NetworkFirst, NetworkOnly, Serwist } from "serwist";
import { precacheIgnoredQueryParameters } from "./sw-precache";

declare global {
  interface WorkerGlobalScope extends SerwistGlobalConfig {
    __SW_MANIFEST: (PrecacheEntry | string)[] | undefined;
  }
}

declare const self: ServiceWorkerGlobalScope;

self.addEventListener("activate", (event) => {
  // Older releases cached authenticated API responses in the shared "apis"
  // cache. Remove those entries so empty/stale user data cannot survive an
  // application upgrade.
  event.waitUntil(caches.delete("apis"));
  // Not waited for: activation must not hang on the network.
  void refreshSavedPages();
});

/** A page's address without its query: the one copy of a page is kept under this. */
function pageKey(url: string): string {
  const key = new URL(url);
  key.search = "";
  key.hash = "";
  return key.href;
}

/**
 * A new release has taken over. The pages saved for offline use were rendered
 * by the last one and load its scripts, which are no longer kept, so offline
 * they would open as a blank or broken page once the browser dropped the old
 * scripts. Fetch each saved page again, a couple at a time. A page that can't
 * be fetched now (offline, signed out) keeps its old copy.
 */
async function refreshSavedPages(): Promise<void> {
  try {
    const cache = await caches.open(PAGES_CACHE_NAME.html);
    const urls = [...new Set((await cache.keys()).map((request) => pageKey(request.url)))];
    const next = async () => {
      for (let url = urls.pop(); url; url = urls.pop()) {
        try {
          const response = await fetch(url, { credentials: "same-origin", redirect: "manual" });
          if (response.status !== 200 || response.redirected) continue;
          const stale = await cache.keys(url, { ignoreSearch: true });
          await Promise.all(stale.map((request) => cache.delete(request)));
          await cache.put(url, response);
        } catch {
          // Keep the old copy.
        }
      }
    };
    await Promise.all([next(), next()]);
  } catch {
    // Cache Storage unavailable: nothing was saved.
  }
}

const serwist = new Serwist({
  precacheEntries: self.__SW_MANIFEST,
  precacheOptions: { ignoreURLParametersMatching: precacheIgnoredQueryParameters },
  skipWaiting: true,
  clientsClaim: true,
  navigationPreload: true,
  // defaultCache serves Next.js JS/CSS/fonts/images cache-first and pages
  // network-first, so previously visited routes render offline; page data then
  // comes from the local PowerSync replica via the intercepted fetch layer.
  runtimeCaching: [
    {
      matcher: ({ sameOrigin, url: { pathname } }) =>
        sameOrigin && pathname.startsWith("/api/"),
      method: "GET",
      handler: new NetworkOnly(),
    },
    {
      // cacheOnNavigation writes HTML to "pages". Browser document requests
      // usually have no Content-Type header, so the default matcher would read
      // "others" instead and miss that HTML on a cold offline navigation.
      matcher: ({ sameOrigin, request, url: { pathname } }) =>
        sameOrigin && !pathname.startsWith("/api/") &&
        (request.mode === "navigate" || request.headers.get("Content-Type")?.includes("text/html") === true),
      handler: new NetworkFirst({
        cacheName: PAGES_CACHE_NAME.html,
        // One copy per page, under its path without the query (see the
        // plugin below): offline "/decks?deck=…" or "/review?decks=…" found
        // nothing and showed the offline page, because only the address first
        // opened had been saved. The saved shell reads the query itself, so
        // the same path with any query can use it. `ignoreSearch` also finds
        // a copy saved with its query by the in-app navigation hook.
        matchOptions: { ignoreSearch: true },
        // Room for the desktop route warm-up (7 core routes + up to 20 decks)
        // on top of pages the user visits. The network is always tried first,
        // so the age limit only matters offline: at a day, opening the app
        // offline two days after last using it showed "You're offline" with
        // the whole library on the device.
        // Counted from when a page was last opened, not from when it was
        // fetched: pages reached by moving around inside the app are never
        // fetched again, so their saved copies kept the date of the first visit.
        plugins: [
          new ExpirationPlugin({
            maxEntries: 64,
            maxAgeSeconds: 30 * 24 * 60 * 60,
            maxAgeFrom: "last-used",
          }),
          {
            cacheKeyWillBeUsed: async ({ request }) => pageKey(request.url),
            // A page asked for after the sign-in ran out answers with a
            // redirect to the sign-in page. Saved under the page's own
            // address, it was replayed offline later, and someone signed in
            // again with all their cards on the device looked signed out.
            cacheWillUpdate: async ({ response }) =>
              response.type === "opaqueredirect" || response.redirected || response.status !== 200
                ? null
                : response,
            // The copy just saved is the newest: older copies of the same
            // page kept with a query would be found first and shown instead.
            cacheDidUpdate: async ({ cacheName, request }) => {
              const cache = await caches.open(cacheName);
              const copies = await cache.keys(request.url, { ignoreSearch: true });
              await Promise.all(
                copies
                  .filter((copy) => copy.url !== request.url)
                  .map((copy) => cache.delete(copy)),
              );
            },
            // A followed redirect can't answer a page load; treat it as not saved.
            cachedResponseWillBeUsed: async ({ cachedResponse }) =>
              cachedResponse?.redirected ? null : (cachedResponse ?? null),
          },
        ],
      }),
    },
    ...defaultCache,
  ],
  fallbacks: {
    entries: [
      {
        url: "/~offline",
        matcher({ request }) {
          return request.destination === "document";
        },
      },
    ],
  },
});

serwist.addEventListeners();

// Study reminders. The payload is small and complete, so nothing has to be
// fetched before the notification can be shown.
type ReminderPush = { id?: string; title?: string; body?: string; path?: string };

self.addEventListener("push", (event) => {
  let reminder: ReminderPush = {};
  try {
    reminder = (event.data?.json() ?? {}) as ReminderPush;
  } catch {
    // A push with no readable payload still has to show something.
  }
  event.waitUntil(
    self.registration.showNotification(reminder.title || "Dekki", {
      body: reminder.body ?? "",
      icon: "/icon-192.png",
      badge: "/icon-192.png",
      // A tag of its own. Chrome on macOS was seen to swallow every other
      // notification that reused one tag after the previous one was closed,
      // and a clicked reminder is always closed.
      tag: `deephaus-reminder-${reminder.id ?? Date.now()}`,
      data: { id: reminder.id ?? null, path: reminder.path ?? "/dashboard" },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  const { id, path } = (event.notification.data ?? {}) as { id: string | null; path?: string };
  event.notification.close();
  const target = new URL(path || "/dashboard", self.location.origin);
  // Only ever open this app.
  const url = target.origin === self.location.origin ? target.href : `${self.location.origin}/dashboard`;
  event.waitUntil(
    (async () => {
      if (id) {
        // Opened reminders are how an ignored kind is told from a useful one.
        await fetch(`/api/notifications/${id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ opened: true }),
          credentials: "same-origin",
        }).catch(() => undefined);
      }
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const open = windows.find((client) => new URL(client.url).origin === self.location.origin);
      if (open) {
        await open.focus();
        await open.navigate(url).catch(() => undefined);
        return;
      }
      await self.clients.openWindow(url);
    })(),
  );
});
