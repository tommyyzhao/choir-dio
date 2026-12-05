import { existsSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";

function collectFiles(rootDir: string): string[] {
  const files: string[] = [];
  const stack = [rootDir];
  while (stack.length > 0) {
    const dir = stack.pop();
    if (!dir) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile()) files.push(full);
    }
  }
  return files.sort();
}

/**
 * Parallel R2 upload of immutable synthesized audio samples (choir-dio-assets/samples/*).
 * Only invoke when public/samples/ changes or forced via --sync-samples / workflow_dispatch.
 */
export async function syncSamples(rootDir = process.cwd(), concurrency = 8): Promise<void> {
  const samplesDir = resolve(rootDir, "public/samples");
  if (!existsSync(samplesDir)) {
    console.log("sync-samples: no public/samples directory, skipping.");
    return;
  }

  const wranglerBin = resolve(rootDir, "node_modules/.bin/wrangler");
  if (!existsSync(wranglerBin)) {
    throw new Error("sync-samples: wrangler missing (run bun install)");
  }

  const files = collectFiles(samplesDir);
  if (files.length === 0) return;

  let cursor = 0;
  const worker = async () => {
    while (true) {
      const idx = cursor++;
      const file = files[idx];
      if (!file) return;
      const rel = relative(samplesDir, file).replace(/\\/g, "/");
      const contentType = file.endsWith(".m4a")
        ? "audio/mp4"
        : file.endsWith(".json")
          ? "application/json"
          : "application/octet-stream";

      const proc = Bun.spawn(
        [
          "bun",
          "--bun",
          wranglerBin,
          "r2",
          "object",
          "put",
          `choir-dio-assets/samples/${rel}`,
          "--file",
          file,
          "--content-type",
          contentType,
          "--cache-control",
          "public, max-age=31536000, immutable",
          "--remote",
        ],
        {
          cwd: rootDir,
          stdout: "pipe",
          stderr: "pipe",
          env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
        },
      );
      const exitCode = await proc.exited;
      if (exitCode !== 0) {
        const errText = await new Response(proc.stderr).text();
        throw new Error(`sync-samples failed on ${rel} (exit ${exitCode}):\n${errText}`);
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, files.length) }, () => worker()));
  console.log(`sync-samples: uploaded ${files.length} files to R2.`);
}

if (import.meta.main) {
  try {
    await syncSamples();
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
