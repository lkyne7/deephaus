// The updater loads electron-updater lazily with import(). The package defines
// `autoUpdater` with a getter, which Node can't expose as a named export of a
// CommonJS module, so the compiled updater must read it from `default`.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

test("electron-updater's autoUpdater is only reachable through default on import()", async () => {
  const updaterModule = await import("electron-updater");
  assert.equal(updaterModule.autoUpdater, undefined);
  assert.ok(Object.getOwnPropertyDescriptor(updaterModule.default, "autoUpdater")?.get);
});

test("the compiled updater reads autoUpdater from default", async () => {
  const source = await readFile(new URL("../dist/main/updater.js", import.meta.url), "utf8");
  assert.match(source, /\.default\.autoUpdater/);
  assert.doesNotMatch(source, /import\("electron-updater"\)\.then\(\(\{\s*autoUpdater/);
});
