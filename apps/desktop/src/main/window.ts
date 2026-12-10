import { BrowserWindow, nativeTheme, net, screen, session, shell, type Session } from "electron";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { DesktopConfig } from "./config";
import { isExternalLinkUrl } from "./external-links";
import { IPC } from "./ipc";
import { saveState, type DesktopState } from "./state";

const PRELOAD = path.join(__dirname, "..", "preload", "index.js");
const OFFLINE_PAGE = path.join(__dirname, "..", "..", "resources", "offline.html");

/** Chromium "aborted" (-3) fires for in-flight loads we replaced ourselves. */
const ERR_ABORTED = -3;

/** The web app's page colours: `--bg-canvas` in apps/web/src/app/globals.css. */
const CANVAS = { light: "#FAF9F5", dark: "#262523" } as const;

/**
 * The window opens after this long even if the page hasn't painted. Until
 * then nothing is on screen but a bouncing Dock icon (nothing at all on
 * Windows), and the first paint waits on the network. An empty window in the
 * page's own colour reads as the app opening; the page fills it in.
 */
const REVEAL_AFTER_MS = 250;

/** The colour the page will paint, so the window never flashes another one. */
function canvasColor(state: DesktopState): string {
  const theme =
    state.theme === "light" || state.theme === "dark"
      ? state.theme
      : nativeTheme.shouldUseDarkColors
        ? "dark"
        : "light";
  return CANVAS[theme];
}

export interface AppWindowOptions {
  /** True when closing the window should keep it, hidden, for a quick reopen. */
  hideOnClose?(): boolean;
}

export interface AppWindow {
  window: BrowserWindow;
  /** Load an app-relative path, or the bundled offline page when that cannot work. */
  loadApp(appPath?: string): Promise<void>;
  /** Client-side navigate when the app is showing, full load otherwise. */
  navigate(appPath: string): Promise<void>;
  isShowingApp(): boolean;
}

function isAppUrl(config: DesktopConfig, url: string): boolean {
  try {
    return new URL(url).origin === config.origin;
  } catch {
    return false;
  }
}

/** The bundled offline page is the only local file the window may show. */
function isOfflinePage(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "file:" && fileURLToPath(parsed) === OFFLINE_PAGE;
  } catch {
    return false;
  }
}

function appPathFromUrl(config: DesktopConfig, url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.origin !== config.origin) return null;
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return null;
  }
}

/** Sessions already set up: a window reopened from the Dock reuses its session. */
const configuredSessions = new WeakSet<Session>();

function configureSession(config: DesktopConfig, appSession: Session): void {
  // Once per session, or each reopened window would add the tag to the user agent again.
  if (configuredSessions.has(appSession)) return;
  configuredSessions.add(appSession);

  // Lets the web app recognise the shell even before the bridge is read.
  appSession.setUserAgent(`${appSession.getUserAgent()} DeepHausDesktop/${config.version}`);

  appSession.setPermissionRequestHandler((webContents, permission, callback) => {
    const requestingApp = isAppUrl(config, webContents.getURL());
    const allowed = new Set([
      // Local replica (OPFS) and media cache must never be evicted.
      "persistent-storage",
      "notifications",
      "clipboard-read",
      "clipboard-sanitized-write",
      "fullscreen",
      // Audio clips are recorded in the card editor.
      "media",
    ]);
    callback(requestingApp && allowed.has(permission));
  });
  appSession.setPermissionCheckHandler((webContents, permission, requestingOrigin) => {
    // Checks from the service worker and the sync worker carry no window.
    const url = webContents?.getURL() || requestingOrigin;
    return (
      isAppUrl(config, url) &&
      ["persistent-storage", "notifications", "clipboard-read", "clipboard-sanitized-write", "fullscreen", "media"].includes(permission)
    );
  });
}

function initialBounds(state: DesktopState): Electron.Rectangle & { maximized: boolean } {
  const saved = state.bounds;
  const fallback = { width: 1280, height: 840 };
  if (!saved) return { ...fallback, x: undefined as unknown as number, y: undefined as unknown as number, maximized: false };
  // Drop bounds that no longer intersect a display (monitor unplugged).
  const visible = screen.getAllDisplays().some((display) => {
    if (saved.x === undefined || saved.y === undefined) return true;
    const { x, y, width, height } = display.workArea;
    return saved.x < x + width && saved.x + saved.width > x && saved.y < y + height && saved.y + saved.height > y;
  });
  if (!visible) return { ...fallback, x: undefined as unknown as number, y: undefined as unknown as number, maximized: false };
  return {
    x: saved.x as number,
    y: saved.y as number,
    width: Math.max(saved.width, 720),
    height: Math.max(saved.height, 520),
    maximized: saved.maximized ?? false,
  };
}

export function createAppWindow(
  config: DesktopConfig,
  state: DesktopState,
  options: AppWindowOptions = {},
): AppWindow {
  const appSession = session.fromPartition(config.partition);
  configureSession(config, appSession);
  // Open the connection to the app's server while the window is being made,
  // so the first request doesn't wait on DNS and the TLS handshake.
  if (/^https?:/.test(config.origin)) {
    try {
      appSession.preconnect({ url: config.origin, numSockets: 2 });
    } catch {
      // Only a head start.
    }
  }

  const bounds = initialBounds(state);
  const window = new BrowserWindow({
    title: config.productName,
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    minWidth: 720,
    minHeight: 520,
    show: false,
    autoHideMenuBar: false,
    backgroundColor: canvasColor(state),
    webPreferences: {
      session: appSession,
      preload: PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: true,
      // Keep compiled code for a script from its first run, not only once it
      // has run a few times: each web release renames the app's scripts, so
      // the launch after one would otherwise compile them all again.
      v8CacheOptions: "bypassHeatCheck",
    },
  });
  let revealed = false;
  const reveal = () => {
    if (revealed || window.isDestroyed()) return;
    revealed = true;
    // Maximizing shows the window, so it waits until there is something to show.
    if (bounds.maximized) window.maximize();
    window.show();
  };
  window.once("ready-to-show", reveal);
  const revealTimer = setTimeout(reveal, REVEAL_AFTER_MS);
  window.once("closed", () => clearTimeout(revealTimer));

  const rememberBounds = () => {
    if (window.isDestroyed()) return;
    const maximized = window.isMaximized();
    const rect = maximized ? state.bounds ?? window.getNormalBounds() : window.getNormalBounds();
    state.bounds = { x: rect.x, y: rect.y, width: rect.width, height: rect.height, maximized };
    saveState(state);
  };
  window.on("resize", rememberBounds);
  window.on("move", rememberBounds);
  window.on("maximize", rememberBounds);
  window.on("unmaximize", rememberBounds);
  window.on("close", (event) => {
    rememberBounds();
    saveState(state, true);
    if (!options.hideOnClose?.()) return;
    // Kept hidden rather than destroyed: reopening shows the same page at
    // once instead of loading the app again.
    event.preventDefault();
    if (window.isFullScreen()) {
      // A full-screen window hidden as it is leaves an empty black space behind.
      window.once("leave-full-screen", () => window.hide());
      window.setFullScreen(false);
    } else {
      window.hide();
    }
  });

  const contents = window.webContents;

  // Everything outside the app origin opens in the system browser (card links
  // included); an address that is not a web page or email goes nowhere.
  contents.on("will-navigate", (event, url) => {
    if (isAppUrl(config, url) || isOfflinePage(url)) return;
    event.preventDefault();
    if (isExternalLinkUrl(url)) void shell.openExternal(url);
  });
  contents.setWindowOpenHandler(({ url }) => {
    if (isAppUrl(config, url)) {
      void contents.loadURL(url);
    } else if (isExternalLinkUrl(url)) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });

  // Where Retry on the offline page goes: the route that was showing or
  // being loaded when the connection dropped.
  let pendingPath = state.lastPath;
  const loadOfflinePage = () => contents.loadFile(OFFLINE_PAGE);

  contents.on("did-finish-load", () => {
    const url = contents.getURL();
    if (!isAppUrl(config, url)) return;
    if (!state.hasLoadedApp) {
      state.hasLoadedApp = true;
    }
    state.lastPath = appPathFromUrl(config, url) ?? state.lastPath;
    pendingPath = state.lastPath;
    saveState(state);
    // Remember the theme chosen in the app for the next launch's window colour.
    void contents
      .executeJavaScript('document.documentElement.getAttribute("data-theme")')
      .then((theme: unknown) => {
        const next = theme === "light" || theme === "dark" ? theme : "system";
        if (state.theme === next) return;
        state.theme = next;
        saveState(state);
      })
      .catch(() => {});
  });
  contents.on("did-navigate-in-page", (_event, url) => {
    const appPath = appPathFromUrl(config, url);
    if (appPath) {
      state.lastPath = appPath;
      pendingPath = appPath;
      saveState(state);
    }
  });

  contents.on("did-fail-load", (_event, errorCode, errorDescription, validatedUrl, isMainFrame) => {
    if (!isMainFrame || errorCode === ERR_ABORTED) return;
    if (!isAppUrl(config, validatedUrl)) return;
    console.warn(`[deephaus-desktop] load failed (${errorCode} ${errorDescription}) for ${validatedUrl}`);
    pendingPath = appPathFromUrl(config, validatedUrl) ?? pendingPath;
    void loadOfflinePage();
  });

  async function loadApp(appPath = pendingPath): Promise<void> {
    pendingPath = appPath;
    // A fresh install has no service worker yet, so a remote load cannot be
    // served from cache; show the bundled page instead of a Chromium error.
    if (!state.hasLoadedApp && !net.isOnline()) {
      await loadOfflinePage();
      return;
    }
    await contents.loadURL(`${config.origin}${appPath}`).catch((error: Error) => {
      // did-fail-load already switched to the offline page.
      console.warn("[deephaus-desktop] loadURL rejected", error.message);
    });
  }

  function isShowingApp(): boolean {
    return isAppUrl(config, contents.getURL());
  }

  async function navigate(appPath: string): Promise<void> {
    if (isShowingApp()) {
      contents.send(IPC.navigate, appPath);
      return;
    }
    await loadApp(appPath);
  }

  return { window, loadApp, navigate, isShowingApp };
}
