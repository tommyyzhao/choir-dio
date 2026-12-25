import { execFileSync } from "node:child_process";
import type { FullConfig } from "@playwright/test";

/** Publishes the example songs. */
export default (config: FullConfig) => {
  const set = ["--service", "Advent 2", "--date", "2026-12-06", "--current"];
  const to = ["--url", config.projects[0]?.use.baseURL ?? "", "--token", "local"];
  execFileSync("bun", ["tools/ingest.ts", "publish", "fixtures", ...set, ...to]);
};
