/** Every check at once: `bun run check`. With `--page`, as before a release, in a browser too. */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { build } from "../scripts/build.js";

/** Runs a command and returns what it printed. Fails with that text if the command does. */
export async function run(command: string, env = {}): Promise<string> {
  return (await measured(command, env)).text;
}
async function measured(command: string, env = {}) {
  const proc = Bun.spawn(["sh", "-c", command], {
    env: { ...process.env, WRANGLER_SEND_METRICS: "false", ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const said = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  if (await proc.exited) throw new Error(`=== ${command} ===\n${said.join("\n").trim()}`);
  return { text: said[0].trim(), cpu: Number(proc.resourceUsage()?.cpuTime.total ?? 0) / 1e6 };
}

const BIN = "node_modules/.bin";
/** What each check runs, and the most seconds of processor it should take on the Mac. */
// The tests only calculate, so a slow one means a busy Mac: the limit is that of all checks, below.
const CHECKS: Record<string, [command: string, budget: number]> = {
  wasm: ["sh rust/build.sh check", 1],
  biome: [`${BIN}/biome check .`, 2],
  types: [`${BIN}/tsc --noEmit`, 3],
  tools: ["bun test --timeout 60000 ./test/*.node.test.ts", 4],
  app: ["bun test --timeout 60000 ./test/app", 6],
  rust: ["cargo test --quiet --locked --manifest-path rust/Cargo.toml", 3],
  server: [`${BIN}/playwright test --project=api`, 8],
};
/** In one run with the server's: two would clear each other's results. */
const PAGE: typeof CHECKS = { server: [`${BIN}/playwright test`, 90] };

const TIMES = ".local/check";

export async function check(page = false): Promise<void> {
  // Once in hundreds of runs the bundler of Bun 1.3.11 never ends.
  const limit = setTimeout(() => {
    console.error("check: not done after two minutes");
    process.exit(1);
  }, 120_000);
  const start = performance.now();
  const since = () => (performance.now() - start) / 1000;
  await build();
  const from = since();
  const checks = Object.entries({ ...CHECKS, ...(page ? PAGE : {}) });
  const results = await Promise.allSettled(
    checks.map(async ([name, [command, budget]]) => {
      const { cpu } = await measured(command);
      return { name, budget, cpu, seconds: since() - from };
    }),
  );
  clearTimeout(limit);
  for (const r of results) if (r.status === "rejected") console.error(r.reason.message);
  const done = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
  if (done.length < results.length) throw new Error("check: failed");

  // A picture of this run for https://ui.perfetto.dev, and one line in the history of all runs.
  mkdirSync(TIMES, { recursive: true });
  const bar = (name: string, tid: number, ts: number, dur: number, args = {}) =>
    ({ ph: "X", pid: 1, name, tid, ts: ts * 1e6, dur: dur * 1e6, args }) as const;
  const bars = [
    bar("build", 0, 0, from),
    ...done.map((d, i) => bar(d.name, i + 1, from, d.seconds, { cpu: d.cpu, budget: d.budget })),
  ];
  writeFileSync(`${TIMES}/trace.json`, JSON.stringify({ traceEvents: bars }));
  const total = since();
  appendFileSync(
    `${TIMES}/times.jsonl`,
    `${JSON.stringify({ at: new Date(), page, total, checks: done })}\n`,
  );
  const past = readFileSync(`${TIMES}/times.jsonl`, "utf8").trim().split("\n").slice(-200);
  const totals = past
    .map((line) => JSON.parse(line) as { page: boolean; total: number })
    .flatMap((t) => (t.page === page ? [t.total] : []))
    .sort((a, b) => a - b);
  const at = (share: number) => totals[Math.floor(share * (totals.length - 1))]?.toFixed(1);
  done.sort((a, b) => b.seconds - a.seconds);
  console.log(
    `check: all passed in ${total.toFixed(1)} s (half of ${totals.length} runs under ${at(0.5)}, 95% under ${at(0.95)}): ` +
      done.map((d) => `${d.name} ${d.seconds.toFixed(1)}`).join(", "),
  );
  // Processor time, because the clock also counts what else the Mac is doing.
  for (const { name, cpu, budget } of done)
    if (cpu > budget) console.warn(`check: ${name} took ${cpu.toFixed(1)} s of ${budget}`);
}

if (import.meta.main) {
  await check(process.argv.includes("--page")).catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
