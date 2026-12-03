import { useNavigation } from "expo-router";
import { useEffect, useRef } from "react";
import { AppState } from "react-native";
import { studyNow } from "@deephaus/shared";
import { nextStudyDayStart } from "@/lib/local-study-settings";
import { getPowerSync, offlineEnabled } from "@/lib/powersync";
import { createResumeRefresher } from "@/lib/refresh-on-resume";

/**
 * Reloads a screen when what it shows may have changed without the user
 * leaving it, on top of the load each screen already does on focus:
 *
 * - the app comes back to the foreground (it may have slept overnight);
 * - the study day rolls over while the screen is open;
 * - new data syncs in from another device, a few seconds after it lands and
 *   never more often than every 15 seconds, so a large sync is not a storm.
 *
 * Only the screen on show reloads, and never while its last reload from here
 * is still running. Pass a loader that keeps what is shown when it fails and
 * shows no spinner; it may return a promise.
 *
 *   const load = useCallback(async () => { ... }, []);
 *   useFocusEffect(useCallback(() => { void load(); }, [load]));
 *   useRefreshOnResume(load);
 */
export function useRefreshOnResume(
  load: () => unknown,
  {
    enabled = true,
    syncGapMs,
  }: {
    enabled?: boolean;
    /** Least time between reloads caused by sync; raise it for a costly screen. */
    syncGapMs?: number;
  } = {},
): void {
  const navigation = useNavigation();
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    const refresher = createResumeRefresher({
      load: () => loadRef.current(),
      isFocused: () => navigation.isFocused(),
      gapMs: syncGapMs,
    });

    // Timers don't run while the app sleeps, so the rollover is also covered
    // by the foreground reload; this is for a screen left open across it.
    let rolloverTimer: ReturnType<typeof setTimeout> | null = null;
    const armRollover = () => {
      void nextStudyDayStart()
        .then((at) => {
          if (disposed) return;
          if (rolloverTimer) clearTimeout(rolloverTimer);
          const wait = Math.max(0, at.getTime() - studyNow().getTime());
          // A moment late, so the reload is surely inside the new day.
          rolloverTimer = setTimeout(() => {
            rolloverTimer = null;
            refresher.now();
            armRollover();
          }, wait + 2_000);
        })
        .catch(() => undefined);
    };
    armRollover();

    // "inactive" is Control Centre or a system alert over the app; only a
    // real trip to the background can have made the screen stale.
    let wasBackground = false;
    const appState = AppState.addEventListener("change", (state) => {
      if (state === "background") {
        wasBackground = true;
        return;
      }
      if (state !== "active" || !wasBackground) return;
      wasBackground = false;
      refresher.now();
      armRollover();
    });

    // Listen to the database rather than useStatus(), which would re-render
    // the whole screen on every sync progress tick.
    let stopSync: (() => void) | undefined;
    if (offlineEnabled) {
      const db = getPowerSync();
      let lastSyncedAt = db.currentStatus.lastSyncedAt?.getTime();
      stopSync = db.registerListener({
        statusChanged: (status) => {
          const next = status.lastSyncedAt?.getTime();
          if (next === lastSyncedAt) return;
          lastSyncedAt = next;
          if (next != null) refresher.soon();
        },
      });
    }

    return () => {
      disposed = true;
      refresher.dispose();
      if (rolloverTimer) clearTimeout(rolloverTimer);
      appState.remove();
      stopSync?.();
    };
  }, [navigation, enabled, syncGapMs]);
}
