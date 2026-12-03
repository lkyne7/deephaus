"use client";
import { SyncHealthReporter } from "@/components/sync-health-reporter";

import { OfflineLibraryProvider } from "@/components/offline-library";

import { PowerSyncContext } from "@powersync/react";
import { useEffect, useMemo, type ReactNode } from "react";
import {
  connectPowerSync,
  getPowerSync,
  offlineEnabled,
  teardownPowerSync,
} from "@/lib/offline/db";
import { clearReviewQueueCache } from "@/lib/study/review-cache";
import { enableSessionEndedRedirect } from "@/lib/auth/session-ended";
import { createClient } from "@/lib/supabase/client";

/**
 * Provides the local PowerSync database to the app shell and manages the sync
 * connection lifecycle. Rendered inside the authenticated (app) layout, so a
 * session exists on mount; sign-out disconnects and clears local data.
 */
export function PowerSyncProvider({ children }: { children: ReactNode }) {
  const db = useMemo(() => (offlineEnabled ? getPowerSync() : null), []);

  // Inside the signed-in app, a sign-in that has ended goes to the sign-in page
  // rather than leaving every page saying it couldn't load.
  useEffect(() => enableSessionEndedRedirect(), []);

  useEffect(() => {
    if (!offlineEnabled) return;
    let active = true;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      void connectPowerSync().catch((error) => {
        console.warn("[powersync] connect failed", error);
        if (active) retryTimer = setTimeout(connect, 5_000);
      });
    };

    clearReviewQueueCache();
    connect();
    window.addEventListener("online", connect);

    // Supabase also sends SIGNED_IN each time the tab becomes visible again (it
    // re-checks the session). Clearing then would wipe the sitting's answers
    // mid-session, so the cache is cleared only when the account changes.
    let userId: string | null | undefined;
    const supabase = createClient();
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      const nextUserId = session?.user.id ?? null;
      if (event === "INITIAL_SESSION") {
        userId = nextUserId;
      } else if (event === "SIGNED_OUT") {
        userId = null;
        clearReviewQueueCache();
        teardownPowerSync(true).catch(() => {});
      } else if (event === "SIGNED_IN") {
        if (nextUserId !== userId) clearReviewQueueCache();
        userId = nextUserId;
        connect();
      }
    });

    return () => {
      active = false;
      if (retryTimer) clearTimeout(retryTimer);
      window.removeEventListener("online", connect);
      data.subscription.unsubscribe();
    };
  }, []);

  // The same tree on the server (no PowerSync there) as in the browser, with
  // the browser-only reporter as a trailing slot: a different tree above the
  // app shifted every React id below it and broke hydration of aria links.
  return (
    <PowerSyncContext.Provider value={db as NonNullable<typeof db>}>
      <OfflineLibraryProvider>{children}</OfflineLibraryProvider>
      {db ? <SyncHealthReporter /> : null}
    </PowerSyncContext.Provider>
  );
}
