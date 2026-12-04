import { defineConfig, devices } from "@playwright/test";

const baseURL = process.env.CHOIR_DIO_E2E_URL ?? "http://127.0.0.1:8787";
const useExternalServer = Boolean(process.env.CHOIR_DIO_E2E_URL);

export default defineConfig({
  testDir: "./test/e2e",
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : [["list"]],
  use: {
    baseURL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "off",
    actionTimeout: 10_000,
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 390, height: 844 },
        hasTouch: true,
      },
    },
  ],
  webServer: useExternalServer
    ? undefined
    : {
        command:
          "pnpm exec wrangler dev --local --port 8787 --ip 127.0.0.1 --local-upstream 127.0.0.1:8787 --show-interactive-dev-session false",
        url: "http://127.0.0.1:8787/api/health",
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
      },
});
