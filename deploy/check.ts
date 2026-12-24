import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildClient } from "../scripts/build-client.js";
import { runBundleBudgetCheck } from "../scripts/check-bundle-size.js";

export interface CheckOptions {
  requireWorker?: boolean;
  skipWorker?: boolean;
  skipBaml?: boolean;
  rootDir?: string;
}

export interface StepTiming {
  name: string;
  durationMs: number;
  skipped?: boolean;
}

export interface CheckResult {
  ok: boolean;
  totalMs: number;
  timings: StepTiming[];
}

interface ExecResult {
  name: string;
  code: number;
  output: string;
  durationMs: number;
}

async function runCmd(
  name: string,
  cmd: string[],
  rootDir: string,
  extraEnv?: Record<string, string>,
): Promise<ExecResult> {
  const t0 = performance.now();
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
  return {
    name,
    code,
    output: [out, err].filter(Boolean).join("\n").trim(),
    durationMs: performance.now() - t0,
  };
}

function newestMtimeMs(targetPath: string): number {
  if (!existsSync(targetPath)) return 0;
  const st = statSync(targetPath);
  if (!st.isDirectory()) return st.mtimeMs;
  let newest = st.mtimeMs;
  for (const entry of readdirSync(targetPath, { withFileTypes: true })) {
    const child = newestMtimeMs(join(targetPath, entry.name));
    if (child > newest) newest = child;
  }
  return newest;
}

async function ensureBamlGenerated(rootDir: string): Promise<StepTiming | null> {
  const nodeIndex = resolve(rootDir, "src/gen/baml-node/baml_sdk/index.ts");
  const missing = !existsSync(nodeIndex);
  let stale = false;
  if (!missing) {
    const genMtime = statSync(nodeIndex).mtimeMs;
    const srcMtime = Math.max(
      newestMtimeMs(resolve(rootDir, "baml_src")),
      newestMtimeMs(resolve(rootDir, "baml.toml")),
    );
    stale = srcMtime > genMtime;
  }
  if (!missing && !stale) return null;

  const res = await runCmd("baml:gen", ["baml", "generate"], rootDir);
  if (res.code !== 0) {
    console.error(`=== FAIL baml:gen ===\n${res.output}`);
    throw new Error("baml generate failed");
  }
  return { name: "baml:gen", durationMs: res.durationMs };
}

/**
 * Fully parallel Bun-native verification pipeline:
 *   All independent checks run simultaneously (biome | tsc | bun test | baml | client build | worker tests | optional wrangler dry-run).
 *   Client build + bundle budgets execute in-process (~20ms total).
 */
export async function runChecks(options: CheckOptions = {}): Promise<CheckResult> {
  const t0 = performance.now();
  const rootDir = options.rootDir ?? process.cwd();
  const requireWorker = Boolean(options.requireWorker);
  const skipWorker = Boolean(options.skipWorker) && !requireWorker;
  const skipBaml = Boolean(options.skipBaml);

  const timings: StepTiming[] = [];
  const dryRunDir = resolve(rootDir, ".wrangler/dry-run");

  try {
    const genTiming = await ensureBamlGenerated(rootDir);
    if (genTiming) timings.push(genTiming);

    const biomeBin = resolve(rootDir, "node_modules/.bin/biome");
    const tscBin = resolve(rootDir, "node_modules/.bin/tsc");
    const vitestBin = resolve(rootDir, "node_modules/.bin/vitest");
    const wranglerBin = resolve(rootDir, "node_modules/.bin/wrangler");

    if (!existsSync(biomeBin) || !existsSync(tscBin)) {
      throw new Error("check: dependencies missing (run bun install)");
    }

    const unitTests = [...new Bun.Glob("{test,tools}/**/*.node.test.ts").scanSync(rootDir)].map(
      (f) => `./${f}`,
    );
    const tasks: Array<Promise<ExecResult>> = [
      runCmd("biome", [biomeBin, "check", "."], rootDir),
      runCmd("tsc", [tscBin, "--noEmit"], rootDir),
      runCmd(
        "bun-test",
        ["bun", "test", ...unitTests.filter((f) => !f.includes("/app/"))],
        rootDir,
      ),
      runCmd(
        "rust-steady",
        ["bun", "test", ...unitTests.filter((f) => f.includes("/app/"))],
        rootDir,
      ),
    ];

    if (!skipBaml) {
      tasks.push(
        (async () => {
          const tBaml = performance.now();
          const c = await runCmd("baml-check", ["baml", "check"], rootDir);
          if (c.code !== 0) return { ...c, name: "baml" };
          const t = await runCmd("baml-test", ["baml", "test"], rootDir);
          return {
            name: "baml",
            code: t.code,
            output: [c.output, t.output].filter(Boolean).join("\n"),
            durationMs: performance.now() - tBaml,
          };
        })(),
      );
    } else {
      timings.push({ name: "baml", durationMs: 0, skipped: true });
    }

    if (!skipWorker) {
      tasks.push(runCmd("worker-tests", [vitestBin, "run", "--project", "workers"], rootDir));
    } else {
      timings.push({ name: "worker-tests", durationMs: 0, skipped: true });
    }

    // In-process Bun.build() client build (~15-25ms)
    const clientBuildPromise = (async (): Promise<ExecResult> => {
      const tb = performance.now();
      try {
        await buildClient(rootDir);
        return { name: "build", code: 0, output: "", durationMs: performance.now() - tb };
      } catch (err) {
        return {
          name: "build",
          code: 1,
          output: err instanceof Error ? err.message : String(err),
          durationMs: performance.now() - tb,
        };
      }
    })();
    tasks.push(clientBuildPromise);

    // Optional worker dry-run runs right after client build completes, still overlapped with vitest/tsc!
    if (requireWorker) {
      tasks.push(
        (async (): Promise<ExecResult> => {
          const buildRes = await clientBuildPromise;
          if (buildRes.code !== 0) {
            return {
              name: "worker-dry-run",
              code: 1,
              output: "skipped after build fail",
              durationMs: 0,
            };
          }
          rmSync(dryRunDir, { recursive: true, force: true });
          return runCmd(
            "worker-dry-run",
            ["bun", "--bun", wranglerBin, "deploy", "--dry-run", "--outdir", dryRunDir],
            rootDir,
            { WRANGLER_SEND_METRICS: "false" },
          );
        })(),
      );
    }

    const results = await Promise.all(tasks);
    let failed = false;
    for (const r of results) {
      timings.push({ name: r.name, durationMs: r.durationMs });
      if (r.code !== 0) {
        failed = true;
        console.error(`=== FAIL ${r.name} ===`);
        if (r.output) console.error(r.output);
      }
    }

    if (failed) {
      return { ok: false, totalMs: performance.now() - t0, timings };
    }

    // In-process bundle size budget enforcement (~4ms via Bun.gzipSync)
    const tBudget = performance.now();
    const budgetOk = runBundleBudgetCheck({
      clientOnly: !requireWorker,
      requireWorker,
      rootDir,
    });
    timings.push({ name: "budget", durationMs: performance.now() - tBudget });

    const totalMs = performance.now() - t0;
    const summary = timings
      .map((t) => (t.skipped ? `${t.name}=skip` : `${t.name}=${Math.round(t.durationMs)}ms`))
      .join(" | ");
    console.log(
      `check: ${budgetOk ? "all passed" : "FAILED"} (${(totalMs / 1000).toFixed(2)}s) [${summary}]`,
    );
    return { ok: budgetOk, totalMs, timings };
  } finally {
    if (requireWorker) {
      rmSync(dryRunDir, { recursive: true, force: true });
    }
  }
}

if (import.meta.main) {
  const args = new Set(process.argv.slice(2));
  if (args.has("-h") || args.has("--help")) {
    console.log("Usage: bun deploy/check.ts [--require-worker] [--skip-worker] [--skip-baml]");
    process.exit(0);
  }
  try {
    const res = await runChecks({
      requireWorker: args.has("--require-worker"),
      skipWorker: args.has("--skip-worker"),
      skipBaml: args.has("--skip-baml"),
    });
    if (!res.ok) process.exit(1);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
