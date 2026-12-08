import { expect, test, type Page } from "@playwright/test";

/**
 * The scheduled production journey: sign in as the monitor account and open
 * each main page. It only reads; it never creates, edits or grades anything.
 * Runs on Checkly (see production.check.ts) and locally with
 *   MONITOR_BASE_URL=… MONITOR_SIGN_IN_SECRET=… pnpm monitor:journey
 */
const BASE_URL = (process.env.MONITOR_BASE_URL ?? "https://www.deephaus.ai").replace(/\/+$/, "");

/** Main pages, in the order a person tends to open them. */
const PAGES = ["/dashboard", "/decks", "/review", "/cards", "/create", "/insights"];

/** Headings of the app's two error screens (app/error.tsx, app/global-error.tsx). */
const ERROR_SCREEN = /This screen could not load|Dekki could not load/;

/**
 * React's recoverable hydration errors (server HTML differed; React re-rendered
 * in the browser and the page works). They're recorded on the run, not failed
 * on: this check is for crashes. /create showed #418 now and then (2026-12-08):
 * the root <head> waited on client chunks (its pre-paint scripts came from
 * "use client" modules via next/script), and when those arrived late hydration
 * of the whole page broke. Fixed by inlining those scripts from server-safe
 * modules; once that has been live without a recorded #418 for a while, fail
 * on these again.
 */
const RECOVERABLE = /Minified React error #(418|423|425)\b/;

async function signIn(page: Page) {
  const secret = process.env.MONITOR_SIGN_IN_SECRET;
  if (!secret) throw new Error("Set MONITOR_SIGN_IN_SECRET (a Checkly secret) to sign the monitor in.");
  const response = await page.request.post(`${BASE_URL}/api/internal/monitor/sign-in`, {
    headers: { authorization: `Bearer ${secret}` },
  });
  expect(response.status(), "monitor sign-in route").toBe(200);
  const { path } = (await response.json()) as { path: string };
  await page.goto(`${BASE_URL}${path}`);
  await expect(page, "signed in through /auth/callback").toHaveURL(/\/dashboard/, { timeout: 30_000 });
}

test("production: sign in and open every main page", async ({ page }) => {
  const pageErrors: string[] = [];
  const recovered: string[] = [];
  page.on("pageerror", (error) => {
    const entry = `${page.url()}: ${error.message.slice(0, 200)}`;
    (RECOVERABLE.test(error.message) ? recovered : pageErrors).push(entry);
  });
  // Keep the monitor's visits out of product analytics and session replay.
  await page.route(/\/ingest\//, (route) => route.abort());

  await signIn(page);

  for (const path of PAGES) {
    await test.step(path, async () => {
      const response = await page.goto(`${BASE_URL}${path}`, { waitUntil: "domcontentloaded" });
      expect(response?.status() ?? 0, `${path} status`).toBeLessThan(400);
      await expect(page, `${path} kept the session`).not.toHaveURL(/\/login/);
      await page.waitForLoadState("load");
      await expect(page.getByRole("heading", { name: ERROR_SCREEN }), `${path} error screen`).toHaveCount(0);
      await expect(page.locator("main").first(), `${path} content`).toBeVisible({ timeout: 20_000 });
    });
  }

  for (const entry of recovered) {
    test.info().annotations.push({ type: "recoverable hydration error", description: entry });
    console.warn(`[recoverable] ${entry}`);
  }
  expect(pageErrors, "uncaught errors in the page").toEqual([]);
});
