import { existsSync } from "node:fs";
import { defineConfig, devices } from "@playwright/test";

const PORT = 8788;
const url = `http://127.0.0.1:${PORT}`;
const wrangler = "node_modules/.bin/wrangler";
const store = "--local --persist-to .wrangler/e2e";

/** `bun run e2e` starts its own server with its own data, and leaves the one for review alone. */
export default defineConfig({
  testDir: "./test/e2e",
  globalSetup: "./test/e2e/seed.ts",
  fullyParallel: true,
  workers: process.env.CI ? 2 : 3,
  retries: process.env.CI ? 1 : 0,
  use: {
    ...devices["Desktop Chrome"],
    ...(existsSync("/usr/bin/google-chrome") ? { channel: "chrome" } : {}),
    baseURL: url,
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    trace: "retain-on-failure",
    actionTimeout: 10_000,
  },
  webServer: {
    command: `bun scripts/build.ts && CI=1 ${wrangler} d1 migrations apply DB ${store} && ${wrangler} dev ${store} --port ${PORT} --ip 127.0.0.1 --var ADMIN_PUBLISH_TOKEN:local --show-interactive-dev-session false`,
    url: `${url}/api/health`,
    env: { WRANGLER_SEND_METRICS: "false" },
    timeout: 120_000,
  },
});
