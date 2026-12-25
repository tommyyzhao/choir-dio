import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test as base } from "@playwright/test";

/** The server as it is deployed, on a free port, with a new empty database and no Cloudflare account. */
export async function newServer() {
  const { createTestHarness } = await import("wrangler"); // slow, so only where a server starts
  const secrets = { ADMIN_PUBLISH_TOKEN: "local" }; // not the real one from .env.local
  return createTestHarness({ workers: [{ configPath: "wrangler.jsonc", secrets }] });
}

/** Browser tests. Those that run side by side each have their own server with the example songs. */
export const test = base.extend<object, { site: string }>({
  site: [
    // biome-ignore lint/correctness/noEmptyPattern: Playwright reads what a fixture needs from here
    async ({}, use) => {
      const server = await newServer();
      const { origin } = (await server.listen()).url;
      await server.getWorker().applyD1Migrations("DB");
      const set = ["--service", "Advent 2", "--date", "2026-12-06"];
      const to = ["--url", origin, "--token", "local"];
      await promisify(execFile)("bun", ["tools/ingest.ts", "publish", "fixtures", ...set, ...to]);
      await use(origin);
      await server.close();
    },
    { scope: "worker" },
  ],
  baseURL: ({ site }, use) => use(site),
});
