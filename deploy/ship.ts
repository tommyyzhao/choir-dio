/**
 * From the committed `main` to the live site: check, migrate, deploy, push, and wait until it answers.
 * GitHub runs it with `--ci` after a push, and has nothing to do if this machine was first.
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

async function ship(): Promise<void> {
  const sha = await run("git rev-parse HEAD");
  if (ci && (await live().catch(() => null))?.rev === sha) return console.log("ship: already live");
  if (!ci) {
    if (await run("git status --porcelain")) throw new Error("ship: commit or stash first");
    if ((await run("git branch --show-current")) !== "main") throw new Error("ship: not on main");
  }
  await check();

  const wrangler = "node_modules/.bin/wrangler";
  await run(`${wrangler} d1 migrations apply DB --remote`, { CI: "true" });
  const deploy = () => run(`${wrangler} deploy --var BUILD_SHA:${sha}`);
  // Cloudflare sometimes fails once.
  await deploy().catch(() => Bun.sleep(2000).then(deploy));
  // Only now, so that GitHub finds it live.
  const push = ci ? undefined : run("git push -q origin HEAD");

  // For some seconds after a deploy the version before can still answer.
  const page = await Bun.file("dist/client/index.html").text();
  let good = 0;
  for (let i = 0; good < 8; i++) {
    if (i === 100) throw new Error(`ship: ${SITE} does not show ${sha}`);
    const now = await live().catch(() => null);
    good = now?.page === page && now.rev === sha ? good + 1 : 0;
    await Bun.sleep(400);
  }
  await push;
  console.log(`ship: ${sha.slice(0, 7)} is live at ${SITE}`);
}

await ship().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
