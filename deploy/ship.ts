/**
 * From the committed `main` to the live site: check, migrate, deploy, push, and wait until it answers.
 * The Deploy button on GitHub runs it with `--ci`.
 */
import { check, run } from "./check.js";

const SITE = "https://spchoir.tz.mt";
const ci = process.argv.includes("--ci");

const live = async () => {
  const get = (path: string) =>
    fetch(`${SITE}${path}?${Math.random()}`, { signal: AbortSignal.timeout(6000) });
  const [page, health] = await Promise.all([get("/"), get("/api/health")]);
  const { ok, rev } = (await health.json()) as { ok: boolean; rev?: string };
  return { page: await page.text(), rev: ok ? rev : undefined };
};

async function shows(sha: string): Promise<void> {
  // For some seconds after a deploy the version before can still answer.
  const page = await Bun.file("dist/client/index.html").text();
  for (let i = 0, good = 0; good < 8; i++) {
    if (i === 100) throw new Error(`ship: ${SITE} does not show ${sha}`);
    const now = await live().catch(() => null);
    good = now?.page === page && now.rev === sha ? good + 1 : 0;
    await Bun.sleep(400);
  }
  // Packed by the build, sent as it is, and unpacked here.
  const app = /\/assets\/app-\w+\.wasm/.exec(page)?.[0];
  const sent = await fetch(SITE + app, { headers: { "accept-encoding": "br" } });
  const whole = Buffer.from(await sent.arrayBuffer());
  const right = whole.equals(Buffer.from(await Bun.file(`dist/client${app}`).arrayBuffer()));
  if (!right || sent.headers.get("content-encoding") !== "br")
    throw new Error(`ship: ${app} does not arrive as built`);
}

async function ship(): Promise<void> {
  const sha = await run("git rev-parse HEAD");
  if (!ci) {
    if (await run("git status --porcelain")) throw new Error("ship: commit or stash first");
    if ((await run("git branch --show-current")) !== "main") throw new Error("ship: not on main");
  }
  await check(true);

  const wrangler = "node_modules/.bin/wrangler";
  // The live version says which migrations it has. If it does not answer, Cloudflare knows.
  const before = (await live().catch(() => null))?.rev ?? "";
  const same = /^[0-9a-f]{40}$/.test(before) && `git diff --quiet ${before} HEAD -- migrations`;
  if (
    !same ||
    !(await run(same).then(
      () => true,
      () => false,
    ))
  )
    await run(`${wrangler} d1 migrations apply DB --remote`, { CI: "true" });
  const deploy = () => run(`${wrangler} deploy --var BUILD_SHA:${sha}`);
  // Cloudflare sometimes fails once.
  await deploy().catch(() => Bun.sleep(2000).then(deploy));
  await Promise.all([ci || run("git push -q origin HEAD"), shows(sha)]);
  console.log(`ship: ${sha.slice(0, 7)} is live at ${SITE}`);
}

await ship().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
