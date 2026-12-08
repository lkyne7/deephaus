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
  page.on("pageerror", (error) => pageErrors.push(`${page.url()}: ${error.message}`));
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

  expect(pageErrors, "uncaught errors in the page").toEqual([]);
});
