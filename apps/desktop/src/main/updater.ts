import { app, BrowserWindow } from "electron";
import type { DesktopUpdateState } from "@deephaus/shared" with { "resolution-mode": "import" };
import type { DesktopConfig } from "./config";
import { IPC } from "./ipc";

const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
// Well after launch: the check, and the download it can start, would
// otherwise compete with the app's own first load and route warm-up.
const FIRST_CHECK_DELAY_MS = 60_000;

let current: DesktopUpdateState = { status: "idle" };
let started = false;
let variant: DesktopConfig["variant"] | null = null;
let updater: Promise<typeof import("electron-updater").autoUpdater> | null = null;

/**
 * The updater library, loaded and set up once, the first time it is needed.
 * Loading it is ~160 files on the main thread, so it waits for the first
 * check instead of running while the page is still starting.
 *
 * electron-updater defines `autoUpdater` with a getter, and Node's `import()`
 * of a CommonJS package can't see getter exports, so the named export is
 * undefined: read it from `default` (module.exports). 1.0.4's first build
 * destructured the named export and every update check failed.
 */
function ensureUpdater() {
  updater ??= import("electron-updater").then((updaterModule) => {
    const autoUpdater = updaterModule.default.autoUpdater;
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    if (variant === "staging") {
      // Staging builds publish as GitHub pre-releases on their own channel.
      autoUpdater.channel = "staging";
      autoUpdater.allowPrerelease = true;
    }

    autoUpdater.on("update-available", (info) => broadcast({ status: "available", version: info.version }));
    autoUpdater.on("download-progress", (progress) =>
      broadcast({ status: "downloading", message: `${Math.round(progress.percent)}%` }),
    );
    autoUpdater.on("update-downloaded", (info) => broadcast({ status: "ready", version: info.version }));
    autoUpdater.on("update-not-available", () => broadcast({ status: "idle", version: app.getVersion() }));
    autoUpdater.on("error", (error) => broadcast({ status: "error", message: error.message }));
    return autoUpdater;
  });
  return updater;
}

function broadcast(state: DesktopUpdateState): void {
  current = state;
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send(IPC.updateState, state);
  }
}

export function currentUpdateState(): DesktopUpdateState {
  return current;
}

/**
 * electron-updater reads `app-update.yml` that electron-builder writes into
 * the packaged app, so unpackaged runs report "unsupported" instead of
 * contacting GitHub.
 */
export async function checkForUpdates(): Promise<DesktopUpdateState> {
  if (!app.isPackaged) {
    broadcast({ status: "unsupported", message: "Updates apply to installed builds only." });
    return current;
  }
  try {
    broadcast({ status: "checking" });
    const autoUpdater = await ensureUpdater();
    const result = await autoUpdater.checkForUpdates();
    if (!result?.updateInfo || !result.isUpdateAvailable) {
      broadcast({ status: "idle", version: app.getVersion() });
    }
  } catch (error) {
    broadcast({ status: "error", message: error instanceof Error ? error.message : String(error) });
  }
  return current;
}

/** Schedules the update checks. Call once at startup, before any check. */
export function startUpdater(config: DesktopConfig): void {
  variant = config.variant;
  if (started || !app.isPackaged) return;
  started = true;
  setTimeout(() => void checkForUpdates(), FIRST_CHECK_DELAY_MS);
  setInterval(() => void checkForUpdates(), CHECK_INTERVAL_MS);
}
