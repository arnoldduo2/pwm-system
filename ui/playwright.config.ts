import { defineConfig, devices } from "@playwright/test";

/**
 * The end-to-end run: a real browser against the UI server, started from source by the worker
 * fixture in `e2e/world.ts` on a store in a temporary folder. One worker, in order: the tests
 * share that store and the server's one-time links.
 */
export default defineConfig({
  testDir: "e2e",
  testMatch: "**/*.spec.ts",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: process.env["CI"] !== undefined,
  reporter: [["list"]],
  outputDir: "test-results",
  timeout: 30_000,
  expect: { timeout: 5_000 },
  use: {
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
