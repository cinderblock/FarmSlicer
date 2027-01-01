import { defineConfig, devices } from "@playwright/test";

/** An address to test instead of the build in dist/demo: the live demo, say. */
const live = process.env.DEMO_URL;
// Service workers need HTTPS or this machine itself, so not its LAN address.
const LOCAL = "http://127.0.0.1:4174";

const viewport = { width: 1280, height: 900 };

export default defineConfig({
  testDir: "./e2e",
  // Not "*.test.ts" or "*.spec.ts": `bun test` runs those.
  testMatch: "*.e2e.ts",
  outputDir: "../../dist/demo-test-results",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : 4,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: "list",
  use: { baseURL: live ?? LOCAL, trace: "retain-on-failure" },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"], viewport } },
    { name: "firefox", use: { ...devices["Desktop Firefox"], viewport } },
    { name: "webkit", use: { ...devices["Desktop Safari"], viewport } },
  ],
  webServer: live
    ? undefined
    : {
        // The address is in wrangler.jsonc.
        command: "bun run serve",
        url: LOCAL,
        reuseExistingServer: false,
      },
});
