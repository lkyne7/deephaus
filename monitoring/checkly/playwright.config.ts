import { defineConfig } from "@playwright/test";

// Local runs of the production journey (`pnpm monitor:journey`). Checkly runs
// the same spec through its BrowserCheck and ignores this file.
export default defineConfig({
  testDir: "__checks__",
  testMatch: "*.spec.ts",
  timeout: 120_000,
  workers: 1,
  use: {
    // PW_CHANNEL=chrome uses installed Google Chrome when Playwright's browsers aren't installed.
    channel: process.env.PW_CHANNEL || undefined,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  reporter: [["list"]],
});
