/** Builds the page into `dist/client`, or the folder given. Every file name holds a hash of its content. */
import {
  cpSync,
  globSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, resolve } from "node:path";
import { promisify } from "node:util";
import { brotliCompress } from "node:zlib";

const KIB = 1024;
/** The most a first visit downloads, packed, and all recordings, of which a song needs some. */
const LIMITS = { wasm: 150 * KIB, js: 10 * KIB, css: 8 * KIB, samples: 6 * KIB * KIB };

const hash = (...parts: (string | Uint8Array)[]) => {
  const hasher = new Bun.CryptoHasher("sha256");
  for (const part of parts) hasher.update(part);
  return hasher.digest("hex").slice(0, 12);
};

export async function build(folder = "dist/client"): Promise<void> {
  process.chdir(resolve(import.meta.dir, ".."));
  const out = resolve(folder);
  const assets = `${out}/assets`;
  rmSync(out, { recursive: true, force: true });
  mkdirSync(assets, { recursive: true });
  cpSync("public", out, { recursive: true });

  const wasm = (path: string) => {
    const bytes = readFileSync(path);
    const name = `${basename(path, ".wasm")}-${hash(bytes)}.wasm`;
    writeFileSync(`${assets}/${name}`, bytes);
    return `/assets/${name}`;
  };
  const bundle = async (entry: string, define: Record<string, string> = {}) => {
    const { outputs } = await Bun.build({
      entrypoints: [entry],
      outdir: assets,
      target: "browser",
      minify: true,
      naming: "[name]-[hash].[ext]",
      define: Object.fromEntries(Object.entries(define).map(([k, v]) => [k, JSON.stringify(v)])),
    });
    const find = (end: string) => outputs.find((o) => o.path.endsWith(end))?.path ?? "";
    return { js: `/assets/${basename(find(".js"))}`, css: `/assets/${basename(find(".css"))}` };
  };

  const app = wasm("src/web/app.wasm");
  const main = await bundle("src/web/host.ts", {
    __CHOIR_DIO_APP_URL__: app,
    __CHOIR_DIO_KERNEL_URL__: wasm("src/web/pitch/yin.wasm"),
    __CHOIR_DIO_KERNEL_PLAIN_URL__: wasm("src/web/pitch/yin-plain.wasm"),
    __CHOIR_DIO_MIXER_URL__: wasm("src/web/audio/mixer.wasm"),
    __CHOIR_DIO_MIXER_PLAIN_URL__: wasm("src/web/audio/mixer-plain.wasm"),
    __CHOIR_DIO_MIXER_WORKLET_URL__: (await bundle("src/web/audio/mixer-worklet.ts")).js,
    __CHOIR_DIO_WORKLET_URL__: (await bundle("src/web/pitch/pitch-worklet.ts")).js,
  });

  // What the page asks for first is already on its way while the app itself downloads.
  const early = [app, "/api/home", "/api/songs"]
    .map((url) => `<link rel="preload" as="fetch" crossorigin href="${url}" />`)
    .join("");
  const html = readFileSync("index.html", "utf8")
    .replace(/ *<script type="module" src="\/src\/web\/host.ts"><\/script>\n/, "")
    .replace(
      "</head>",
      `${early}<script type="module" crossorigin src="${main.js}"></script>` +
        `<link rel="stylesheet" crossorigin href="${main.css}" /></head>`,
    );
  writeFileSync(`${out}/index.html`, html);

  // Only browsers without SIMD fetch the plain modules; the worker keeps them on use.
  const files = globSync(["manifest.webmanifest", "brand/*", "assets/*"], { cwd: out })
    .filter((file) => !file.includes("-plain-"))
    .sort();
  const version = hash(html, ...files.flatMap((f) => [f, readFileSync(`${out}/${f}`)]));
  const list = JSON.stringify(["/", ...files.map((f) => `/${f}`)]);
  const worker = readFileSync("public/sw.js", "utf8")
    .replace('VERSION = "dev"', `VERSION = "${version}"`)
    .replace('FILES = ["/"]', () => `FILES = ${list}`);
  writeFileSync(`${out}/sw.js`, worker);

  // Packed as small as can be; the server sends these to every browser that takes them.
  const pack = async (file: string) =>
    writeFileSync(`${file}.br`, await promisify(brotliCompress)(readFileSync(file)));
  await Promise.all(globSync(`${assets}/*`).map(pack));

  const size = (pattern: string) =>
    globSync(pattern, { cwd: out })
      .filter((file) => !file.includes("-plain-"))
      .reduce((sum, file) => sum + statSync(`${out}/${file}`).size, 0);
  const sizes = {
    wasm: size("assets/*.wasm.br"),
    js: size("assets/*.js.br"),
    css: size("assets/*.css.br"),
    samples: size("samples/**/*.*"),
  };
  const kib = (n: number) => (n / KIB).toFixed(1);
  const names = Object.keys(LIMITS) as (keyof typeof LIMITS)[];
  console.log(names.map((n) => `${n} ${kib(sizes[n])}/${kib(LIMITS[n])} KiB`).join(", "));
  const over = names.filter((n) => !sizes[n] || sizes[n] > LIMITS[n]);
  if (over.length) throw new Error(`Empty or too big: ${over.join(", ")}`);
}

if (import.meta.main) await build(process.argv[2]);
