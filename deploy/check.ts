/** Every check at once: `bun run check`. */
import { build } from "../scripts/build.js";

/** Runs a command and returns what it printed. Fails with that text if the command does. */
export async function run(command: string, env = {}): Promise<string> {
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
  return said[0].trim();
}

const BIN = "node_modules/.bin";
const CHECKS = [
  `${BIN}/biome check .`,
  `${BIN}/tsc --noEmit`,
  "bun test ./test/rules.node.test.ts ./test/pitch.node.test.ts ./test/ingest.node.test.ts",
  "bun test ./test/app", // slow: on its own
  `${BIN}/vitest run`,
  "cargo test --quiet --locked --manifest-path rust/app/Cargo.toml",
];

export async function check(): Promise<void> {
  const start = performance.now();
  const time = async (name: string, job: Promise<unknown>) => {
    await job;
    return `${name.replace(/^.*\/| .*(?=\/)|--.*$/g, "").trim()} ${((performance.now() - start) / 1000).toFixed(1)} s`;
  };
  const results = await Promise.allSettled([
    time("build", build()),
    ...CHECKS.map((command) => time(command, run(command))),
  ]);
  for (const r of results) if (r.status === "rejected") console.error(r.reason.message);
  if (results.some((r) => r.status === "rejected")) throw new Error("check: failed");
  console.log(
    `check: all passed: ${results.map((r) => r.status === "fulfilled" && r.value).join(", ")}`,
  );
}

if (import.meta.main) {
  await check().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
