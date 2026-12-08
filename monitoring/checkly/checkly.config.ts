import { defineConfig } from "checkly";

export default defineConfig({
  projectName: "Dekki production",
  logicalId: "dekki-production-monitoring",
  checks: {
    checkMatch: "__checks__/**/*.check.ts",
    // The journey spec runs only through its BrowserCheck, not as a check of its own.
    browserChecks: { testMatch: [] },
  },
  cli: {
    runLocation: "us-east-1",
  },
});
