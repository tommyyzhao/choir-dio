import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, join, resolve } from "node:path";

export interface BuildClientResult {
  outDir: string;
  mainJs: string;
  mainCss: string | null;
  workletJs: string;
  buildVersion: string;
  durationMs: number;
}

function sha256Hex(chunks: ReadonlyArray<string | Uint8Array>): string {
  const hasher = new Bun.CryptoHasher("sha256");
  for (const chunk of chunks) {
    hasher.update(chunk);
  }
  return hasher.digest("hex");
}

/**
 * Native Bun.build() production client bundler (~25ms end-to-end vs ~500ms+ Vite).
 * Emits content-hashed ES modules + CSS, copies public/, rewrites index.html, and stamps sw.js.
 */
export async function buildClient(rootDir = process.cwd()): Promise<BuildClientResult> {
  const t0 = performance.now();
  const outDir = resolve(rootDir, "dist/client");
  const assetsDir = join(outDir, "assets");

  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(assetsDir, { recursive: true });

  const publicDir = resolve(rootDir, "public");
  if (existsSync(publicDir)) {
    cpSync(publicDir, outDir, { recursive: true });
  }

  const kernel = readFileSync(resolve(rootDir, "src/web/pitch/yin.wasm"));
  const kernelName = `yin-${sha256Hex([kernel]).slice(0, 12)}.wasm`;
  writeFileSync(join(assetsDir, kernelName), kernel);

  // 1. Build AudioWorklet module first so its hashed URL can be statically inlined into the app bundle.
  const workletRes = await Bun.build({
    entrypoints: [resolve(rootDir, "src/web/pitch/yin-worklet.ts")],
    outdir: assetsDir,
    target: "browser",
    format: "esm",
    minify: true,
    naming: "[name]-[hash].[ext]",
  });
  if (!workletRes.success) {
    const msg = workletRes.logs.map((l) => l.message).join("\n");
    throw new Error(`Client worklet build failed:\n${msg}`);
  }
  const workletOut = workletRes.outputs.find((o) => o.path.endsWith(".js"));
  if (!workletOut) {
    throw new Error("Client worklet build emitted no JS output.");
  }
  const workletJs = basename(workletOut.path);

  // 2. Build Preact app bundle + minified stylesheet with exact worklet URL inlined.
  const appRes = await Bun.build({
    entrypoints: [resolve(rootDir, "src/web/main.tsx")],
    outdir: assetsDir,
    target: "browser",
    format: "esm",
    minify: true,
    splitting: false,
    naming: "index-[hash].[ext]",
    define: {
      __CHOIR_DIO_KERNEL_URL__: JSON.stringify(`/assets/${kernelName}`),
      __CHOIR_DIO_WORKLET_URL__: JSON.stringify(`/assets/${workletJs}`),
      "process.env.NODE_ENV": JSON.stringify("production"),
    },
  });
  if (!appRes.success) {
    const msg = appRes.logs.map((l) => l.message).join("\n");
    throw new Error(`Client app build failed:\n${msg}`);
  }

  const mainJsOut = appRes.outputs.find((o) => o.path.endsWith(".js"));
  const mainCssOut = appRes.outputs.find((o) => o.path.endsWith(".css"));
  if (!mainJsOut) {
    throw new Error("Client app build emitted no JS entry output.");
  }
  const mainJs = basename(mainJsOut.path);
  const mainCss = mainCssOut ? basename(mainCssOut.path) : null;

  // 3. Rewrite index.html with hashed script + stylesheet tags.
  const rawHtml = readFileSync(resolve(rootDir, "index.html"), "utf8");
  const scriptTag = '<script type="module" src="/src/web/main.tsx"></script>';
  if (!rawHtml.includes(scriptTag)) {
    throw new Error(`Expected ${scriptTag} in index.html`);
  }
  const headInject = mainCss
    ? `    <script type="module" crossorigin src="/assets/${mainJs}"></script>\n    <link rel="stylesheet" crossorigin href="/assets/${mainCss}" />\n  </head>`
    : `    <script type="module" crossorigin src="/assets/${mainJs}"></script>\n  </head>`;
  const builtHtml = rawHtml
    .replace(`    ${scriptTag}\n`, "")
    .replace(scriptTag, "")
    .replace("  </head>", headInject);
  writeFileSync(join(outDir, "index.html"), builtHtml, "utf8");

  // 4. Stamp sw.js with SHA-256 build hash + immutable asset SHELL_URLS.
  const swPath = join(outDir, "sw.js");
  let buildVersion = "dev";
  if (existsSync(swPath)) {
    const assetFiles = readdirSync(assetsDir).sort();
    const hashedInputs = [
      "index.html",
      "manifest.webmanifest",
      "brand/saint-pauls-cross.png",
      ...assetFiles.map((f) => `assets/${f}`),
    ];
    const hashChunks: Array<string | Uint8Array> = [];
    for (const rel of hashedInputs) {
      const full = join(outDir, rel);
      if (!existsSync(full)) continue;
      hashChunks.push(rel);
      hashChunks.push(readFileSync(full));
    }
    buildVersion = sha256Hex(hashChunks).slice(0, 12);
    const shellUrls = [
      "/",
      ...hashedInputs.filter((rel) => rel !== "index.html").map((rel) => `/${rel}`),
    ];
    const swSource = readFileSync(swPath, "utf8")
      .replace("__CHOIR_DIO_SW_VERSION__", buildVersion)
      .replace(
        'const SHELL_URLS = ["/", "/manifest.webmanifest"];',
        `const SHELL_URLS = ${JSON.stringify(shellUrls)};`,
      );
    writeFileSync(swPath, swSource, "utf8");
  }

  return {
    outDir,
    mainJs,
    mainCss,
    workletJs,
    buildVersion,
    durationMs: performance.now() - t0,
  };
}

if (import.meta.main) {
  const res = await buildClient();
  console.log(
    `build-client: ${res.mainJs}${res.mainCss ? ` + ${res.mainCss}` : ""} + ${res.workletJs} (sw ${res.buildVersion}) in ${Math.round(res.durationMs)}ms`,
  );
}
