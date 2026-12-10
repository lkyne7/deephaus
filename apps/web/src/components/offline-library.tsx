"use client";
import { formatBytes } from "@/components/create/composer-sources";
import { getOfflineUserId } from "@/lib/offline/identity";
import { analytics } from "@/lib/analytics/client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@powersync/react";
import { createLibraryMediaSource, type LibraryMediaSource } from "@deephaus/local-db";
import {
  isDesktopApp,
  OfflineMediaLibrary,
  setActiveMediaVerifier,
  setActiveMedia,
  type MediaReadiness,
} from "@deephaus/shared";
import {
  browserMediaStorage,
  clearActiveMediaCache,
  mediaDownloadsEnabled,
} from "@/lib/offline/media";
import {
  getPowerSync,
  ensurePowerSyncAccountReady,
  offlineEnabled,
} from "@/lib/offline/db";
import { createClient } from "@/lib/supabase/client";
import { useSyncHealth } from "@/lib/offline/use-sync-health";
import { useDesktopBridge } from "@/components/desktop/use-desktop-bridge";
type LibraryControls = {
  state: MediaReadiness | null;
  pending: number;
  uploadError: boolean;
  paused: boolean;
  togglePaused: () => void;
  retry: () => void;
};
/** Files the desktop app downloads at once. */
const DESKTOP_MEDIA_DOWNLOADS = 4;
const LibraryContext = createContext<LibraryControls | null>(null);
export function useOfflineLibrary() { return useContext(LibraryContext); }

// Own the download lifecycle at app scope; opening settings only displays it.
export function OfflineLibraryProvider({ children }: { children: ReactNode }) {
  // Always the same element: the server never has offline storage, so choosing
  // the tree by `offlineEnabled` rendered a different one there than here.
  return <Library enabled={offlineEnabled && mediaDownloadsEnabled}>{children}</Library>;
}
function Library({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  // Read the cached account after hydration: the server has no localStorage,
  // so starting from it would render a different tree than the server did.
  const [userId, setUserId] = useState<string | null>(null);
  const [controls, setControls] = useState<LibraryControls | null>(null);
  useEffect(() => {
    if (!enabled) return;
    setUserId(getOfflineUserId());
    const client = createClient();
    let active = true;
    void client.auth.getSession().then(({ data }) => {
      if (active) setUserId(data.session?.user.id ?? getOfflineUserId());
    });
    const { data } = client.auth.onAuthStateChange((_e, s) =>
      setUserId(s?.user.id ?? getOfflineUserId()),
    );
    return () => {
      active = false;
      data.subscription.unsubscribe();
    };
  }, [enabled]);
  // `children` keeps one position whatever the account state: wrapping it
  // only once a user is known remounted the whole app (and refetched every
  // page) each time the id was resolved during load.
  return (
    <LibraryContext.Provider value={userId ? controls : null}>
      {userId ? <AccountLibrary key={userId} userId={userId} onControls={setControls} /> : null}
      {children}
    </LibraryContext.Provider>
  );
}
function AccountLibrary({
  userId,
  onControls,
}: {
  userId: string;
  onControls: (controls: LibraryControls | null) => void;
}) {
  const syncHealth = useSyncHealth();
  const wasOffline = useRef(false);
  const { status, online } = syncHealth;
  const { data: pending } = useQuery<{ count: number }>(
    "SELECT COUNT(*) count FROM ps_crud",
  );
  const [state, setState] = useState<MediaReadiness | null>(null),
    [paused, setPaused] = useState(false);
  const manager = useRef<OfflineMediaLibrary | null>(null);
  const refresh = useRef<() => Promise<void>>(async () => {});
  const media = useRef<LibraryMediaSource | null>(null);
  const lastSyncedAt = status.lastSyncedAt?.getTime();
  useEffect(() => {
    let active = true,
      busy = false,
      refreshRequested = false;
    const library = new OfflineMediaLibrary(
      browserMediaStorage(userId),
      (next, entries) => {
        if (active) {
          setState(next);
          setActiveMedia(entries);
        }
      },
      // The desktop app keeps the whole collection on disk by default, and an
      // imported one can need tens of thousands of images.
      { concurrency: isDesktopApp() ? DESKTOP_MEDIA_DOWNLOADS : 1 },
    );
    manager.current = library;
    // Rescans card text only after cards change, in short batches.
    const source = createLibraryMediaSource(getPowerSync(), userId);
    media.current = source;
    setActiveMediaVerifier((urls) => library.verify(urls));
    const update = async () => {
      library.setDataReady(false);
      if (busy) {
        refreshRequested = true;
        return;
      }
      busy = true;
      refreshRequested = false;
      try {
        if (!(await ensurePowerSyncAccountReady()))
          throw new Error("Sign in to verify your library");
        await library.verify();
        await library.reconcile(
          await source.read(),
          !!getPowerSync().currentStatus.hasSynced &&
            (!navigator.onLine || !getPowerSync().currentStatus.dataFlowStatus.downloading),
        );
        await library.run();
      } catch {
        if (active)
          setState((s) =>
            s
              ? {
                  ...s,
                  state: "Needs attention",
                  error:
                    "Could not check the downloaded library. Retry when connected.",
                }
              : null,
          );
      } finally {
        busy = false;
        if (active && refreshRequested) void update();
      }
    };
    refresh.current = update;
    void library.initialize().then(update);
    const timer = setInterval(() => {
      void update();
    }, 60_000);
    const focus = () => {
      void update();
    };
    window.addEventListener("focus", focus);
    return () => {
      active = false;
      library.stop();
      manager.current = null;
      source.dispose();
      media.current = null;
      clearInterval(timer);
      window.removeEventListener("focus", focus);
      setActiveMediaVerifier(null);
      setActiveMedia([]);
      clearActiveMediaCache();
    };
  }, [userId]);
  useEffect(() => {
    manager.current?.setPaused(paused || !online);
    // Back from offline: files that failed while the connection was bad get
    // their tries back, or an outage left them failed until "Check downloads".
    if (online && !paused) void manager.current?.run(wasOffline.current);
    wasOffline.current = !online;
  }, [online, paused]);
  useEffect(() => {
    // A disconnected transport may keep "downloading" set while reconnecting.
    // The last completed snapshot remains usable after verifying its files.
    if (online) manager.current?.setDataReady(false);
    if (!online || !status.dataFlowStatus.downloading) void refresh.current();
  }, [online, status.hasSynced, lastSyncedAt, status.dataFlowStatus.downloading]);
  const reportedFailure = useRef(false);
  useEffect(() => {
    const failed = state?.state === "Needs attention";
    if (failed && !reportedFailure.current)
      analytics.capture("offline_download_failed", {
        media_total: state?.total,
        media_downloaded: state?.downloaded,
      });
    reportedFailure.current = failed;
  }, [state]);
  const pendingCount = Number(pending?.[0]?.count ?? 0);
  // Changes made offline wait; only an upload refused with a connection is a failure.
  const uploadError = syncHealth.uploadFailed;
  useEffect(() => {
    onControls({
      state, pending: pendingCount, uploadError,
      paused, togglePaused: () => setPaused(value => !value),
      retry: () => {
        media.current?.invalidate();
        void refresh.current().then(() => manager.current?.run(true));
      },
    });
  }, [onControls, state, pendingCount, uploadError, paused]);
  useEffect(() => () => onControls(null), [onControls]);
  return null;
}

export function OfflineLibrarySettings() {
  const library = useOfflineLibrary();
  // The same on the server as in the browser's first render; the desktop
  // wording follows once the bridge is read.
  const desktop = useDesktopBridge() !== null;
  const place = desktop ? "this computer" : "this browser";
  if (!library) return null;
  const { state, paused, pending, uploadError, togglePaused, retry } = library;
  const label = paused ? "Downloads paused" : state?.state === "Ready offline" ? "Downloaded" : state?.state ?? "Checking downloads…";
  return (
    <section className="dhs-sec" aria-label="Offline library">
      <h2>Offline downloads</h2>
      <p className="dhs-lede">
        Keep card images and audio on {place} for studying without a connection. Downloads continue while you use Dekki.
      </p>
      <div role="status" className="dhs-row dhs-row--flush">
        <div className="dhs-row__main">
          <div className="dhs-row__title">{label}</div>
          <div className="dhs-muted">
            {state?.downloaded ?? 0}/{state?.total ?? 0} files · {formatBytes(state?.bytes ?? 0)} on {place}
          </div>
          <div className="dhs-muted">
            {pending === 0 ? "All changes synced" : `${pending} changes waiting to sync`}
          </div>
        </div>
        <button type="button" className="btn btn-secondary btn-sm" onClick={togglePaused} disabled={!state}>{paused ? "Resume downloads" : "Pause downloads"}</button>
        <button type="button" className="btn btn-secondary btn-sm" onClick={retry} disabled={!state}>Check downloads</button>
      </div>
      {(state?.total ?? 0) > 0 ? (
        <div className="dh-meter dhs-meter-gap"><span style={{ width: `${Math.min(100, ((state?.downloaded ?? 0) / (state?.total ?? 1)) * 100)}%` }} /></div>
      ) : null}
      {state?.error && <p role="alert" className="dhs-error">{state.error}</p>}
      {uploadError && <p role="alert" className="dhs-help">Your changes are saved on {place}. Syncing them failed and will be tried again; if this goes on, <a href="/login">sign in again</a>.</p>}
    </section>
  );
}
