import { contextBridge, ipcRenderer } from "electron";
import type {
  DesktopBridge,
  DesktopNotification,
  DesktopUpdateState,
} from "@deephaus/shared" with { "resolution-mode": "import" };
import type { BootstrapInfo } from "../main/ipc";

// Sandboxed preloads cannot require sibling modules, so the channel names are
// repeated here. Keep in sync with src/main/ipc.ts (checked by test/ipc.test.mjs).
const IPC = {
  bootstrap: "deephaus:bootstrap",
  openExternal: "deephaus:open-external",
  setBadge: "deephaus:set-badge",
  notify: "deephaus:notify",
  checkForUpdates: "deephaus:check-for-updates",
  retry: "deephaus:retry",
  navigate: "deephaus:navigate",
  updateState: "deephaus:update-state",
} as const;

const info = ipcRenderer.sendSync(IPC.bootstrap) as BootstrapInfo;

const onApp = window.location.origin === info.origin;
const onShellPage = window.location.protocol === "file:";

if (onApp) {
  // Only the signed-in app listens for menu shortcuts and links. On any other
  // page (pricing, sign-in) they load the address instead of doing nothing.
  let navigateHandlers = 0;
  ipcRenderer.on(IPC.navigate, (_event, path: string) => {
    if (navigateHandlers === 0) window.location.assign(path);
  });
  const bridge: DesktopBridge = {
    version: info.version,
    platform: info.platform as DesktopBridge["platform"],
    variant: info.variant,
    openExternal: (url) => ipcRenderer.invoke(IPC.openExternal, url),
    setBadgeCount: (count) => ipcRenderer.send(IPC.setBadge, count),
    notify: (notification: DesktopNotification) => ipcRenderer.send(IPC.notify, notification),
    onNavigate: (handler) => {
      const listener = (_event: Electron.IpcRendererEvent, path: string) => handler(path);
      ipcRenderer.on(IPC.navigate, listener);
      navigateHandlers += 1;
      return () => {
        ipcRenderer.off(IPC.navigate, listener);
        navigateHandlers -= 1;
      };
    },
    checkForUpdates: () => ipcRenderer.invoke(IPC.checkForUpdates) as Promise<DesktopUpdateState>,
    onUpdateState: (handler) => {
      const listener = (_event: Electron.IpcRendererEvent, state: DesktopUpdateState) => handler(state);
      ipcRenderer.on(IPC.updateState, listener);
      return () => ipcRenderer.off(IPC.updateState, listener);
    },
  };
  contextBridge.exposeInMainWorld("deephausDesktop", bridge);
}

if (onShellPage) {
  contextBridge.exposeInMainWorld("deephausDesktopShell", {
    productName: info.variant === "production" ? "DeepHaus" : `DeepHaus ${info.variant}`,
    retry: () => ipcRenderer.send(IPC.retry),
  });
}
