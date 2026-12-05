import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { runChecks } from "./check.js";
import { syncSamples } from "./sync-samples.js";
import { verifyLive } from "./verify-live.js";

const BACKEND_PATH_RE =
  /^(src\/worker\/|src\/shared\/|baml_src\/|baml\.toml$|migrations\/|wrangler\.jsonc$|package\.json$|bun\.lock$|test\/.*\.worker\.test\.ts$|vitest\.config\.ts$)/;
const BAML_PATH_RE = /^(baml_src\/|baml\.toml$)/;
const MIGRATIONS_PATH_RE = /^migrations\//;
const SAMPLES_PATH_RE = /^public\/samples\//;

async function gitOutput(
  args: string[],
  rootDir: string,
): Promise<{ code: number; stdout: string }> {
  const proc = Bun.spawn(["git", ...args], { cwd: rootDir, stdout: "pipe", stderr: "pipe" });
  const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  return { code, stdout: stdout.trim() };
}

async function probeLiveRevision(prodUrl: string): Promise<string | null> {
  try {
    const res = await fetch(`${prodUrl}/api/health`, {
      headers: { "Cache-Control": "no-cache" },
      signal: AbortSignal.timeout(3500),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { rev?: string };
    return typeof body.rev === "string" && body.rev.length > 0 ? body.rev : null;
  } catch {
    return null;
  }
}

async function runCmd(
  cmd: string[],
  rootDir: string,
  extraEnv?: Record<string, string>,
): Promise<{ code: number; output: string }> {
  const proc = Bun.spawn(cmd, {
    cwd: rootDir,
    stdout: "pipe",
    stderr: "pipe",
    env: extraEnv ? { ...process.env, ...extraEnv } : process.env,
  });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, output: [out, err].filter(Boolean).join("\n").trim() };
}

function isRetryableDeployError(output: string): boolean {
  return (
    output.includes("Authentication error [code: 10000]") ||
    output.includes("-> 502 ") ||
    output.includes("-> 503 ") ||
    output.includes("-> 504 ") ||
    output.includes("504 Gateway Timeout") ||
    output.includes("502 Bad Gateway")
  );
}

/**
 * One command from committed HEAD to verified live on https://spchoir.tz.mt:
 *   bun deploy/ship.ts [--full] [--migrate] [--sync-samples] [--e2e] [--allow-branch]
 *
 * Diff-aware fast path:
 * - Probes live rev concurrently at t=0ms (0ms critical-path cost)
 * - Runs fast parallel checks + 15ms Bun client build + 50 bun:test unit tests (~0.5s!)
 * - Automatically skips unchanged Worker tests / BAML checks / D1 migrations / R2 samples unless touched or --full
 * - Deploys directly via Bun-hosted Wrangler with transient Cloudflare 5xx/OAuth retry
 * - Overlaps git push inside native Bun HTTP/2 verify-live (~3.3s) so GitHub Actions skips deploy in ~2s
 */
async function main(): Promise<void> {
  const rootDir = resolve(import.meta.dir, "..");
  process.chdir(rootDir);

  const prodUrl = (process.env.CHOIR_DIO_PRODUCTION_URL ?? "https://spchoir.tz.mt").replace(
    /\/+$/,
    "",
  );

  let forceFull = false;
  let forceMigrate = false;
  let forceSamples = false;
  let runE2e = false;
  let allowBranch = false;

  for (const arg of process.argv.slice(2)) {
    if (arg === "--full") forceFull = true;
    else if (arg === "--migrate") forceMigrate = true;
    else if (arg === "--sync-samples") forceSamples = true;
    else if (arg === "--e2e") runE2e = true;
    else if (arg === "--allow-branch") allowBranch = true;
    else if (arg === "-h" || arg === "--help") {
      console.log(
        "Usage: bun deploy/ship.ts [--full] [--migrate] [--sync-samples] [--e2e] [--allow-branch]",
      );
      process.exit(0);
    } else {
      console.error(`ship: unknown option: ${arg}`);
      process.exit(2);
    }
  }

  const t0 = performance.now();

  // Start probing live rev immediately at t=0ms in parallel with git preflight checks.
  const liveProbePromise = probeLiveRevision(prodUrl);

  const [statusRes, branchRes, shaRes, shortShaRes] = await Promise.all([
    gitOutput(["status", "--porcelain"], rootDir),
    gitOutput(["rev-parse", "--abbrev-ref", "HEAD"], rootDir),
    gitOutput(["rev-parse", "HEAD"], rootDir),
    gitOutput(["rev-parse", "--short", "HEAD"], rootDir),
  ]);

  if (statusRes.stdout.length > 0) {
    console.error("ship: commit or stash first (working tree is dirty)");
    process.exit(1);
  }
  if (!allowBranch && branchRes.stdout !== "main") {
    console.error(`ship: on branch '${branchRes.stdout}'; switch to main or pass --allow-branch`);
    process.exit(1);
  }

  const wranglerBin = resolve(rootDir, "node_modules/.bin/wrangler");
  if (!existsSync(wranglerBin)) {
    console.error("ship: dependencies missing (run bun install)");
    process.exit(1);
  }

  const sha = shaRes.stdout;
  const shortSha = shortShaRes.stdout;

  // Determine changed files since currently live commit (or upstream).
  const liveRev = await liveProbePromise;
  let diffBase = "";
  if (liveRev) {
    const hasCommit = await gitOutput(["cat-file", "-e", `${liveRev}^{commit}`], rootDir);
    if (hasCommit.code === 0) diffBase = liveRev;
  }
  if (!diffBase) {
    const upstream = await gitOutput(["rev-parse", "--verify", "-q", "@{u}"], rootDir);
    if (upstream.code === 0 && upstream.stdout) {
      diffBase = upstream.stdout;
    } else {
      const originMain = await gitOutput(["rev-parse", "--verify", "-q", "origin/main"], rootDir);
      if (originMain.code === 0 && originMain.stdout) diffBase = originMain.stdout;
    }
  }

  let changedFiles: string[] | null = null;
  if (diffBase) {
    const diffRes = await gitOutput(["diff", "--name-only", diffBase, "HEAD"], rootDir);
    if (diffRes.code === 0) {
      changedFiles = diffRes.stdout ? diffRes.stdout.split("\n").filter(Boolean) : [];
    }
  }

  const hasMatch = (re: RegExp) =>
    changedFiles === null ? true : changedFiles.some((f) => re.test(f));

  const needWorkerTests = forceFull || hasMatch(BACKEND_PATH_RE);
  const needBaml = forceFull || hasMatch(BAML_PATH_RE);
  const needMigrate = forceMigrate || hasMatch(MIGRATIONS_PATH_RE);
  const needSamples = forceSamples || hasMatch(SAMPLES_PATH_RE);

  // 1. Run parallel Bun-native verification + 15ms client build.
  const tChecks0 = performance.now();
  const checkRes = await runChecks({
    rootDir,
    requireWorker: false,
    skipWorker: !needWorkerTests,
    skipBaml: !needBaml,
  });
  if (!checkRes.ok) {
    process.exit(1);
  }

  if (runE2e) {
    const prep = await runCmd(
      [wranglerBin, "d1", "migrations", "apply", "DB", "--local", "--force"],
      rootDir,
      { WRANGLER_SEND_METRICS: "false" },
    );
    if (prep.code !== 0) {
      console.error(prep.output);
      process.exit(1);
    }
    const seed = await runCmd(
      [
        "bun",
        "tools/choir-ingest/cli.ts",
        "publish",
        "fixtures",
        "--service",
        "Advent 2",
        "--date",
        "2026-12-06",
        "--current",
        "--local",
      ],
      rootDir,
    );
    if (seed.code !== 0) {
      console.error(seed.output);
      process.exit(1);
    }
    const pw = Bun.spawn([resolve(rootDir, "node_modules/.bin/playwright"), "test"], {
      cwd: rootDir,
      stdout: "inherit",
      stderr: "inherit",
    });
    if ((await pw.exited) !== 0) process.exit(1);
  }
  const checksMs = performance.now() - tChecks0;

  // 2. Apply migrations / sync samples if changed, then deploy Worker + static assets.
  const tDeploy0 = performance.now();
  const wranglerEnv = { WRANGLER_SEND_METRICS: "false" };

  if (needMigrate) {
    console.log("ship: applying remote D1 migrations...");
    const d1 = await runCmd(
      ["bun", "--bun", wranglerBin, "d1", "migrations", "apply", "DB", "--remote", "--force"],
      rootDir,
      wranglerEnv,
    );
    if (d1.code !== 0) {
      console.error(d1.output);
      process.exit(1);
    }
  }

  if (needSamples) {
    console.log("ship: syncing public/samples to R2...");
    await syncSamples(rootDir);
  }

  const deployCmd = ["bun", "--bun", wranglerBin, "deploy", "--var", `BUILD_SHA:${sha}`];
  let deployRes = await runCmd(deployCmd, rootDir, wranglerEnv);
  if (deployRes.code !== 0 && isRetryableDeployError(deployRes.output)) {
    console.log("ship: transient Cloudflare API/auth error during deploy, retrying once...");
    await Bun.sleep(1500);
    deployRes = await runCmd(deployCmd, rootDir, wranglerEnv);
  }
  if (deployRes.code !== 0) {
    console.error(deployRes.output);
    process.exit(1);
  }
  const deployMs = performance.now() - tDeploy0;

  // 3. Push to origin AFTER Worker upload so GitHub Actions sees rev == github.sha and skips deploy in ~2s,
  // overlapping git push completely inside the ~3.3s HTTP/2 edge stability verification.
  const tVerify0 = performance.now();
  const pushPromise = runCmd(["git", "push", "-q", "origin", "HEAD"], rootDir);

  let verifyErr: unknown = null;
  try {
    await verifyLive({
      baseUrl: prodUrl,
      expectedSha: sha,
      indexHtmlPath: resolve(rootDir, "dist/client/index.html"),
    });
  } catch (err) {
    verifyErr = err;
  }

  const pushRes = await pushPromise;
  if (verifyErr) {
    if (pushRes.code !== 0 && pushRes.output) console.error(pushRes.output);
    console.error(verifyErr instanceof Error ? verifyErr.message : String(verifyErr));
    process.exit(1);
  }
  if (pushRes.code !== 0) {
    if (pushRes.output) console.error(pushRes.output);
    console.error(`ship: live at ${prodUrl}, but git push failed`);
    process.exit(1);
  }

  const verifyMs = performance.now() - tVerify0;
  const totalMs = performance.now() - t0;
  console.log(
    `ship: live at ${prodUrl} (${shortSha}, checks ${(checksMs / 1000).toFixed(2)}s, deploy ${(deployMs / 1000).toFixed(2)}s, verify+push ${(verifyMs / 1000).toFixed(2)}s, total ${(totalMs / 1000).toFixed(2)}s)`,
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
