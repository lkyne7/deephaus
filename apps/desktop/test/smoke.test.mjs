// Launches the built shell against a throwaway local origin and checks the
// bridge, the user agent, external-link handling and the offline first run.
// Requires `pnpm build` first (the package test script does this).
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "@playwright/test";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pageHtml = (url) => `<!doctype html><title>Fake DeepHaus</title><main id="app">ok</main>
<p id="path">${url}</p>
<a id="external" href="https://example.com/outside" target="_blank">out</a>`;

let server;
let origin;
const userDataDirs = [];

before(async () => {
  server = createServer((request, response) => {
    response.setHeader("content-type", "text/html");
    response.end(pageHtml(request.url));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  for (const dir of userDataDirs) rmSync(dir, { recursive: true, force: true });
});

async function launch(extraEnv = {}, extraArgs = []) {
  const userData = mkdtempSync(path.join(tmpdir(), "deephaus-desktop-"));
  userDataDirs.push(userData);
  // Some hosts (VS Code, agent harnesses) export ELECTRON_RUN_AS_NODE, which
  // would turn the binary into plain Node and skip the Electron runtime.
  const { ELECTRON_RUN_AS_NODE: _ignored, ...baseEnv } = process.env;
  const app = await electron.launch({
    args: [root, ...extraArgs],
    env: {
      ...baseEnv,
      APP_VARIANT: "development",
      DEEPHAUS_DESKTOP_ORIGIN: origin,
      DEEPHAUS_DESKTOP_USER_DATA: userData,
      ...extraEnv,
    },
  });
  const page = await app.firstWindow();
  return { app, page, userData };
}

test("exposes the desktop bridge on app pages with a tagged user agent", async () => {
  const { app, page } = await launch();
  try {
    await page.waitForSelector("#app");
    const bridge = await page.evaluate(() => {
      const b = window.deephausDesktop;
      return b && { version: b.version, variant: b.variant, platform: b.platform, hasNavigate: typeof b.onNavigate };
    });
    assert.equal(bridge.variant, "development");
    assert.equal(bridge.platform, process.platform);
    assert.equal(bridge.hasNavigate, "function");
    assert.match(await page.evaluate(() => navigator.userAgent), /DeepHausDesktop\/\d+\.\d+\.\d+/);
    assert.equal(await page.evaluate(() => window.deephausDesktopShell), undefined);
  } finally {
    await app.close();
  }
});

test(
  "closing the window on macOS keeps it, and the Dock brings the same page back",
  // Only macOS keeps the app running with no window.
  { skip: process.platform !== "darwin" },
  async () => {
    const { app, page } = await launch();
    try {
      await page.waitForSelector("#app");
      await page.evaluate(() => {
        window.__kept = true;
      });
      const result = await app.evaluate(async ({ app: electronApp, BrowserWindow }) => {
        const [window] = BrowserWindow.getAllWindows();
        const settle = () => new Promise((resolve) => setTimeout(resolve, 300));
        window.close();
        await settle();
        const hidden = !window.isDestroyed() && !window.isVisible();
        electronApp.emit("activate");
        await settle();
        return { hidden, windows: BrowserWindow.getAllWindows().length, visible: window.isVisible() };
      });
      assert.deepEqual(result, { hidden: true, windows: 1, visible: true });
      // The page was never reloaded.
      assert.equal(await page.evaluate(() => window.__kept), true);
    } finally {
      await app.close();
    }
  },
);

test(
  "a window opened after the last one is gone loads the app and tags the user agent once",
  { skip: process.platform !== "darwin" },
  async () => {
    const { app, page } = await launch();
    try {
      await page.waitForSelector("#app");
      const reopened = app.waitForEvent("window");
      await app.evaluate(async ({ app: electronApp, BrowserWindow }) => {
        const [window] = BrowserWindow.getAllWindows();
        await new Promise((resolve) => {
          window.once("closed", resolve);
          // Not a close the person asked for: the window is really gone.
          window.destroy();
        });
        electronApp.emit("activate");
      });
      const next = await reopened;
      await next.waitForSelector("#app");
      const tags = await next.evaluate(() => navigator.userAgent.match(/DeepHausDesktop\//g)?.length);
      assert.equal(tags, 1);
    } finally {
      await app.close();
    }
  },
);

test("the window opens in the page colour of the theme last used", async () => {
  const { app, page } = await launch();
  try {
    await page.waitForSelector("#app");
    const colour = await app.evaluate(({ BrowserWindow, nativeTheme }) => ({
      background: BrowserWindow.getAllWindows()[0].getBackgroundColor().toUpperCase(),
      dark: nativeTheme.shouldUseDarkColors,
    }));
    assert.equal(colour.background, colour.dark ? "#262523" : "#FAF9F5");
  } finally {
    await app.close();
  }
});

test("menu navigation reaches the page through the bridge", async () => {
  const { app, page } = await launch();
  try {
    await page.waitForSelector("#app");
    await page.evaluate(() => {
      window.__paths = [];
      window.deephausDesktop.onNavigate((p) => window.__paths.push(p));
    });
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].webContents.send("deephaus:navigate", "/decks/abc");
    });
    await page.waitForFunction(() => window.__paths.length === 1);
    assert.deepEqual(await page.evaluate(() => window.__paths), ["/decks/abc"]);
  } finally {
    await app.close();
  }
});

test("New Deck in the menu starts a new deck, also from a page that does not listen for it", async () => {
  const { app, page } = await launch();
  try {
    await page.waitForSelector("#app");
    await app.evaluate(({ Menu }) => {
      const file = Menu.getApplicationMenu().items.find((item) => item.label === "File");
      file.submenu.items.find((item) => item.label === "New Deck").click();
    });
    // Plain /create reopens the last deck.
    await page.waitForURL("**/create?new=1", { timeout: 5000 });
  } finally {
    await app.close();
  }
});

test(
  "bringing back a window whose page crashed loads the app again",
  { skip: process.platform !== "darwin" },
  async () => {
    const { app, page } = await launch();
    try {
      await page.waitForSelector("#app");
      // Reported, not real: Playwright ends the test when a page it drives crashes.
      const reloaded = await app.evaluate(async ({ app: electronApp, BrowserWindow }) => {
        const { webContents } = BrowserWindow.getAllWindows()[0];
        webContents.isCrashed = () => true;
        const loaded = new Promise((resolve) => {
          webContents.once("did-finish-load", () => resolve(true));
          setTimeout(() => resolve(false), 3000);
        });
        electronApp.emit("activate");
        return loaded;
      });
      assert.equal(reloaded, true);
    } finally {
      await app.close();
    }
  },
);

test("a first launch from a link that leads nowhere still opens the app", async () => {
  const { app, page } = await launch({}, ["deephaus-desktop-dev://auth/callback"]);
  try {
    await page.waitForSelector("#app", { timeout: 10_000 });
  } finally {
    await app.close();
  }
});

test("shows the bundled offline page when a fresh install cannot reach the app", async () => {
  // A closed port behaves like no network for a first run.
  const dead = createServer();
  await new Promise((resolve) => dead.listen(0, "127.0.0.1", resolve));
  const deadOrigin = `http://127.0.0.1:${dead.address().port}`;
  await new Promise((resolve) => dead.close(resolve));

  const { app, page } = await launch({ DEEPHAUS_DESKTOP_ORIGIN: deadOrigin });
  try {
    await page.waitForSelector("#retry");
    assert.match(await page.url(), /offline\.html$/);
    assert.equal(await page.evaluate(() => typeof window.deephausDesktopShell?.retry), "function");
    assert.equal(await page.evaluate(() => window.deephausDesktop), undefined);
  } finally {
    await app.close();
  }
});

test("Retry returns to the route that was showing when the connection dropped", async () => {
  // Its own origin, so stopping it doesn't affect the other tests.
  const flaky = createServer((request, response) => {
    response.setHeader("content-type", "text/html");
    response.end(pageHtml(request.url));
  });
  await new Promise((resolve) => flaky.listen(0, "127.0.0.1", resolve));
  const port = flaky.address().port;
  const flakyOrigin = `http://127.0.0.1:${port}`;

  const { app, page } = await launch({ DEEPHAUS_DESKTOP_ORIGIN: flakyOrigin });
  try {
    await page.waitForSelector("#app");
    // Client-side navigation, as the web app's router does.
    await page.evaluate(() => history.pushState({}, "", "/decks/current?tab=cards"));
    await page.waitForURL("**/decks/current?tab=cards");

    flaky.closeAllConnections();
    await new Promise((resolve) => flaky.close(resolve));
    await page.reload().catch(() => {});
    await page.waitForSelector("#retry");

    await new Promise((resolve) => flaky.listen(port, "127.0.0.1", resolve));
    await page.locator("#retry").click();
    await page.waitForSelector("#app");
    assert.equal(page.url(), `${flakyOrigin}/decks/current?tab=cards`);
    assert.equal(await page.textContent("#path"), "/decks/current?tab=cards");
  } finally {
    await app.close();
    flaky.closeAllConnections();
    await new Promise((resolve) => flaky.close(() => resolve()));
  }
});
