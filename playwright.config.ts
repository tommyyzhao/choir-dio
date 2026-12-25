import { existsSync } from "node:fs";
import { availableParallelism } from "node:os";
import { defineConfig, devices } from "@playwright/test";

process.env.WRANGLER_LOG ??= "error";
process.env.WRANGLER_SEND_METRICS = "false";

/** Everything that needs the server: its answers (`api`), and the page in a browser (`page`). */
export default defineConfig({
  testDir: "./test",
  fullyParallel: true,
  workers: Math.ceil(availableParallelism() / 2),
  projects: [
    { name: "api", testMatch: "api.spec.ts", fullyParallel: false },
    {
      name: "page",
      testMatch: "e2e/*.spec.ts",
      use: {
        ...devices["Desktop Chrome"],
        ...(existsSync("/usr/bin/google-chrome") ? { channel: "chrome" } : {}),
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        trace: "retain-on-failure",
        actionTimeout: 10_000,
      },
    },
  ],
});
