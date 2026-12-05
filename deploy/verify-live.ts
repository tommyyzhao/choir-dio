import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

export interface VerifyLiveOptions {
  baseUrl?: string;
  expectedSha?: string;
  indexHtmlPath?: string;
  requiredConsecutive?: number;
  minStableSpanMs?: number;
  pollIntervalMs?: number;
  maxAttempts?: number;
}

export interface VerifyLiveResult {
  polls: number;
  consecutiveMatches: number;
  durationMs: number;
  baseUrl: string;
  sha: string;
}

function sha256Hex(data: string | Uint8Array): string {
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(data);
  return hasher.digest("hex");
}

async function resolveGitHeadSha(): Promise<string> {
  const proc = Bun.spawn(["git", "rev-parse", "HEAD"], { stdout: "pipe", stderr: "pipe" });
  const text = await new Response(proc.stdout).text();
  if ((await proc.exited) !== 0) {
    throw new Error("verify-live: failed to resolve git HEAD");
  }
  return text.trim();
}

/**
 * Confirms Cloudflare edge has switched stably past the ~3s flip-back window using
 * native Bun HTTP/2 keep-alive fetch() + Bun.CryptoHasher (zero subprocess forks).
 */
export async function verifyLive(options: VerifyLiveOptions = {}): Promise<VerifyLiveResult> {
  const t0 = performance.now();
  const baseUrl = (
    options.baseUrl ??
    process.env.CHOIR_DIO_PRODUCTION_URL ??
    "https://spchoir.tz.mt"
  ).replace(/\/+$/, "");
  const wantSha = options.expectedSha ?? (await resolveGitHeadSha());
  const indexHtmlPath = resolve(options.indexHtmlPath ?? "dist/client/index.html");
  const requiredConsecutive = options.requiredConsecutive ?? 8;
  const minStableSpanMs = options.minStableSpanMs ?? 3000;
  const pollIntervalMs = options.pollIntervalMs ?? 380;
  const maxAttempts = options.maxAttempts ?? 120;

  if (!existsSync(indexHtmlPath)) {
    throw new Error(`verify-live: missing ${indexHtmlPath}`);
  }
  const wantHtmlHash = sha256Hex(readFileSync(indexHtmlPath));

  let consecutive = 0;
  let firstMatchMs = 0;
  let attempts = 0;
  let lastHtml = "none";
  let lastHealth = "none";
  const nonce = `${process.pid}`;

  while (attempts < maxAttempts) {
    attempts += 1;
    const pollStart = performance.now();
    const qs = `ship=${attempts}_${nonce}`;

    try {
      const [htmlRes, healthRes] = await Promise.all([
        fetch(`${baseUrl}/?${qs}`, {
          headers: { "Cache-Control": "no-cache" },
          signal: AbortSignal.timeout(6000),
        }),
        fetch(`${baseUrl}/api/health?${qs}`, {
          headers: { "Cache-Control": "no-cache" },
          signal: AbortSignal.timeout(6000),
        }),
      ]);

      if (htmlRes.ok && healthRes.ok) {
        const [htmlBytes, healthText] = await Promise.all([
          htmlRes.arrayBuffer(),
          healthRes.text(),
        ]);
        const gotHtmlHash = sha256Hex(new Uint8Array(htmlBytes));
        lastHtml = gotHtmlHash;
        lastHealth = healthText.trim();

        let healthOk = false;
        try {
          const parsed = JSON.parse(healthText) as { ok?: boolean; rev?: string };
          healthOk = parsed.ok === true && parsed.rev === wantSha;
        } catch {
          healthOk = false;
        }

        if (gotHtmlHash === wantHtmlHash && healthOk) {
          if (consecutive === 0) firstMatchMs = performance.now();
          consecutive += 1;
          const spanMs = performance.now() - firstMatchMs;
          if (consecutive >= requiredConsecutive && spanMs >= minStableSpanMs) {
            const durationMs = performance.now() - t0;
            console.log(
              `verify-live: confirmed ${consecutive}/${requiredConsecutive} polls at ${baseUrl} (${wantSha}) in ${(durationMs / 1000).toFixed(2)}s`,
            );
            return {
              polls: attempts,
              consecutiveMatches: consecutive,
              durationMs,
              baseUrl,
              sha: wantSha,
            };
          }
        } else {
          consecutive = 0;
          firstMatchMs = 0;
        }
      } else {
        consecutive = 0;
        firstMatchMs = 0;
      }
    } catch {
      consecutive = 0;
      firstMatchMs = 0;
    }

    const elapsed = performance.now() - pollStart;
    const waitMs = Math.max(0, pollIntervalMs - elapsed);
    if (waitMs > 0) {
      await Bun.sleep(waitMs);
    }
  }

  throw new Error(
    `verify-live: timed out waiting for stable build ${wantSha} at ${baseUrl}\n` +
      `  expected html=${wantHtmlHash}, last html=${lastHtml}\n` +
      `  last /api/health=${lastHealth}`,
  );
}

if (import.meta.main) {
  const [baseUrl, expectedSha, indexHtmlPath] = process.argv.slice(2);
  try {
    await verifyLive({
      baseUrl: baseUrl || undefined,
      expectedSha: expectedSha || undefined,
      indexHtmlPath: indexHtmlPath || undefined,
    });
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
