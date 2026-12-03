import { posthog } from "@/lib/posthog";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { AppState, Switch, View } from "react-native";
import { useQuery } from "@powersync/react";
import * as Network from "expo-network";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { createLibraryMediaSource, type LibraryMediaSource } from "@deephaus/local-db";
import {
  OfflineMediaLibrary,
  setActiveMediaVerifier,
  setActiveMedia,
  type MediaReadiness,
} from "@deephaus/shared";
import { useNeedsSignIn } from "@/hooks/use-needs-sign-in";
import { useSyncHealth } from "@/hooks/use-sync-health";
import { useAuth } from "@/lib/auth-context";
import { shouldPauseMediaDownloads } from "@/lib/media-download-policy";
import {
  getPowerSync,
  ensurePowerSyncAccountReady,
  offlineEnabled,
} from "@/lib/powersync";
import { mediaDownloadsEnabled, nativeMediaStorage } from "@/lib/media-storage";
import { useTheme } from "@/lib/theme-context";
import { Button } from "@/components/ui/button";
import { UIText } from "@/components/ui/text";
type LibraryControls = {
  state: MediaReadiness | null;
  pending: number;
  /** Why saved changes are not syncing, when it is not just being offline. */
  uploadNote: string | null;
  paused: boolean;
  cellular: boolean;
  togglePaused: () => void;
  setCellular: (enabled: boolean) => void;
  retry: () => void;
};
const LibraryContext = createContext<LibraryControls | null>(null);

export function OfflineLibraryProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  return offlineEnabled && mediaDownloadsEnabled && user ? (
    <AccountLibrary key={user.id} userId={user.id}>{children}</AccountLibrary>
  ) : <>{children}</>;
}
function AccountLibrary({ userId, children }: { userId: string; children: ReactNode }) {
  const { status, uploadFailed } = useSyncHealth();
  const needsSignIn = useNeedsSignIn();
  const { data: pending } = useQuery<{ count: number }>(
    "SELECT COUNT(*) count FROM ps_crud",
  );
  const [state, setState] = useState<MediaReadiness | null>(null),
    [cellular, setCellular] = useState(false),
    [paused, setPaused] = useState(false);
  const manager = useRef<OfflineMediaLibrary | null>(null),
    policy = useRef({ cellular, paused });
  policy.current = { cellular, paused };
  const refresh = useRef<() => Promise<void>>(async () => {});
  const media = useRef<LibraryMediaSource | null>(null);
  const lastSyncedAt = status.lastSyncedAt?.getTime();
  useEffect(() => {
    void AsyncStorage.getItem(`deephaus:media-cellular:${userId}`).then((v) =>
      setCellular(v === "true"),
    );
  }, [userId]);
  useEffect(() => {
    let active = true,
      busy = false,
      refreshRequested = false;
    const library = new OfflineMediaLibrary(
      nativeMediaStorage(userId),
      (next, entries) => {
        if (active) {
          setState(next);
          setActiveMedia(entries);
        }
      },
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
        await ensurePowerSyncAccountReady(userId);
        const network = await Network.getNetworkStateAsync();
        library.setPaused(shouldPauseMediaDownloads(AppState.currentState, policy.current, network));
        await library.verify();
        await library.reconcile(
          await source.read(),
          !!getPowerSync().currentStatus.hasSynced &&
            (network.isConnected === false ||
              network.isInternetReachable === false ||
              !getPowerSync().currentStatus.dataFlowStatus.downloading),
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
                    "Could not check device storage. Retry when connected.",
                }
              : null,
          );
      } finally {
        busy = false;
        if (active && refreshRequested) void update();
      }
    };
    const networkListener = Network.addNetworkStateListener((network) => {
      const pause = shouldPauseMediaDownloads(AppState.currentState, policy.current, network);
      library.setPaused(pause);
      void update();
    });
    refresh.current = update;
    void library.initialize().then(update);
    const timer = setInterval(() => {
      void update();
    }, 60_000);
    const listener = AppState.addEventListener("change", (s) => {
      if (s === "active") void update();
      else library.setPaused(true);
    });
    return () => {
      active = false;
      library.stop();
      manager.current = null;
      source.dispose();
      media.current = null;
      clearInterval(timer);
      listener.remove();
      networkListener.remove();
      setActiveMediaVerifier(null);
      setActiveMedia([]);
    };
  }, [userId]);
  useEffect(() => {
    void refresh.current();
  }, [
    cellular,
    paused,
    status.hasSynced,
    lastSyncedAt,
    status.dataFlowStatus.downloading,
  ]);
  const reportedFailure = useRef(false);
  useEffect(() => {
    const failed = state?.state === "Needs attention";
    if (failed && !reportedFailure.current)
      posthog.capture("offline_download_failed", {
        media_total: state?.total,
        media_downloaded: state?.downloaded,
      });
    reportedFailure.current = failed;
  }, [state]);
  // Being offline is neither of these: the changes are only waiting.
  const uploadNote = needsSignIn
    ? "Your changes are saved on this device. Sign in again to sync."
    : uploadFailed
      ? "Your changes are saved on this device. Syncing them failed and will be tried again."
      : null;
  return (
    <LibraryContext.Provider value={{
      state, pending: Number(pending?.[0]?.count ?? 0), uploadNote,
      paused, cellular, togglePaused: () => setPaused(value => !value),
      setCellular: (enabled) => {
        setCellular(enabled);
        void AsyncStorage.setItem(`deephaus:media-cellular:${userId}`, String(enabled));
      },
      retry: () => {
        media.current?.invalidate();
        void refresh.current().then(() => manager.current?.run(true));
      },
    }}>
      {children}
    </LibraryContext.Provider>
  );
}

/** Null when offline downloads aren't available for this account. */
export function useOfflineLibrary() {
  return useContext(LibraryContext);
}

export function OfflineLibrarySettings() {
  const library = useOfflineLibrary();
  const { colors } = useTheme();
  if (!library) return null;
  const { state, pending, uploadNote, paused, cellular, togglePaused, setCellular, retry } = library;
  const label = paused ? "Downloads paused" : state?.state === "Ready offline" ? "Downloaded" : state?.state ?? "Checking downloads…";
  return (
    <View style={{ gap: 14, paddingVertical: 24, borderTopWidth: 1, borderTopColor: colors.line }}>
      <UIText variant="subtitle" accessibilityRole="header">Offline downloads</UIText>
      <UIText variant="muted">Keep card images and audio on this device for studying without a connection.</UIText>
      <View accessibilityLabel="Offline library" accessibilityLiveRegion="polite" style={{ gap: 4 }}>
        <UIText style={{ color: colors.fgPrimary }}>{label}</UIText>
        <UIText variant="muted">{state?.downloaded ?? 0}/{state?.total ?? 0} files · {((state?.bytes ?? 0) / 1048576).toFixed(1)} MB on this device</UIText>
        <UIText variant="muted">{pending === 0 ? "All changes synced" : `${pending} changes waiting to sync`}</UIText>
      </View>
      {state?.error && <UIText accessibilityRole="alert" style={{ color: colors.fgError }}>{state.error}</UIText>}
      {uploadNote && <UIText accessibilityRole="alert">{uploadNote}</UIText>}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 16, minHeight: 52, paddingVertical: 10, borderTopWidth: 1, borderBottomWidth: 1, borderColor: colors.line }}>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <UIText style={{ color: colors.fgPrimary }}>Use cellular data</UIText>
          <UIText variant="muted">{cellular ? "Downloads can use Wi-Fi or cellular data." : "Downloads wait for Wi-Fi."}</UIText>
        </View>
        <Switch accessibilityLabel="Use cellular data for downloads" value={cellular} onValueChange={setCellular} trackColor={{ true: colors.accent, false: colors.bgActive }} ios_backgroundColor={colors.bgActive} />
      </View>
      <View style={{ flexDirection: "row", gap: 8 }}>
        <Button variant="secondary" size="sm" style={{ flex: 1 }} label={paused ? "Resume downloads" : "Pause downloads"} onPress={togglePaused} disabled={!state} />
        <Button variant="secondary" size="sm" style={{ flex: 1 }} label="Check downloads" onPress={retry} disabled={!state} />
      </View>
    </View>
  );
}
