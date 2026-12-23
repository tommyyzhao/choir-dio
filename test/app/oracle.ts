import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import type { SongScore } from "../../src/shared/baml.js";

const BUILT = "rust/app/target/oracle/wasm32-unknown-unknown/debug/app.wasm";

/** The app crate, built with its JSON test calls. */
export function loadOracle() {
  // Several measurements at once share one build made before.
  if (!process.env.ORACLE_BUILT) build();
  const wasm = readFileSync(BUILT);
  const api = new WebAssembly.Instance(new WebAssembly.Module(wasm), {
    // Every character is 6 wide.
    host: {
      measure: (_f: number, _n: number, at: number, length: number) =>
        6 * decode(at, length).length,
      ...{ page() {}, orders() {}, word() {}, paint() {} },
    },
  }).exports as unknown as {
    memory: WebAssembly.Memory;
    oracle_reserve(n: number): number;
    oracle(): number;
    oracle_length(): number;
  };
  const decode = (at: number, length: number) =>
    new TextDecoder().decode(new Uint8Array(api.memory.buffer, at, length));
  // biome-ignore lint/suspicious/noExplicitAny: test answers have many shapes
  return (...call: unknown[]): any => {
    const input = new TextEncoder().encode(JSON.stringify(call));
    const at = api.oracle_reserve(input.length);
    new Uint8Array(api.memory.buffer, at, input.length).set(input);
    const out = api.oracle();
    return JSON.parse(decode(out, api.oracle_length()));
  };
}

function build() {
  // Debug checks stay on: arithmetic overflow must fail a test.
  const target = ["--target", "wasm32-unknown-unknown", "--target-dir", "target/oracle"];
  const run = spawnSync("cargo", ["build", "--features", "oracle", ...target, "--quiet"], {
    cwd: "rust/app",
    encoding: "utf8",
  });
  if (run.status !== 0) throw new Error(run.stderr);
}

/** The fixtures, or every song listed in the file `RULES_SONGS`. */
export function loadSongs(): SongScore[] {
  const list = process.env.RULES_SONGS;
  const files: string[] = list
    ? JSON.parse(readFileSync(list, "utf8"))
    : readdirSync("fixtures").flatMap((f) => (f.endsWith(".json") ? [`fixtures/${f}`] : []));
  const songs: SongScore[] = files.map((f) => JSON.parse(readFileSync(f, "utf8")));
  // The fixtures have neither per-verse music nor free rhythm, so give one song both.
  const plain = songs.find((s) => s.verses.length > 1 && s.is_strophic) as SongScore;
  const bars = Math.ceil((plain.total_beats - plain.pickup_beats) / plain.beats_per_measure);
  songs.push({
    ...plain,
    bar_starts: Array.from(
      { length: bars },
      (_, b) => plain.pickup_beats + b * plain.beats_per_measure,
    ),
    verse_music: [
      {
        verses: [2],
        parts: { ...plain.parts, Alto: plain.parts.Soprano },
        accompaniment: plain.parts.Tenor,
      },
    ],
  });
  return songs;
}

export function random(seed: number) {
  let s = seed;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) | 0;
    return (s >>> 0) / 2 ** 32;
  };
}

/** Numbers within 1e-6, null as good as missing, everything else equal. */
export function same(a: unknown, b: unknown, path: string): void {
  if (typeof a === "number" && typeof b === "number") {
    if (Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a))) return;
  } else if (a && b && typeof a === "object" && typeof b === "object") {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)]))
      same((a as never)[k], (b as never)[k], `${path}.${k}`);
    return;
  } else if ((a ?? null) === (b ?? null)) return;
  throw new Error(`${path}: ${JSON.stringify(a)} is not ${JSON.stringify(b)}`);
}
