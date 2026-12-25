import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import type { PartName, SongScore } from "../../src/shared/types.js";

const BUILT = "rust/target/oracle/wasm32-unknown-unknown/debug/app.wasm";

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
  const run = spawnSync(
    "cargo",
    ["build", "--locked", "-p", "app", "--features", "oracle", ...target, "--quiet"],
    {
      cwd: "rust",
      encoding: "utf8",
    },
  );
  if (run.status !== 0) throw new Error(run.stderr);
}

/** In this order, which `steady.json` numbers them by. */
const FIXTURES = [
  "old-hundredth",
  "if-ye-love-me",
  "o-come-o-come-emmanuel",
  "carols/joy-to-the-world-antioch",
  "carols/god-rest-you-merry-gentlemen",
].map((name) => `fixtures/${name}.json`);

/** The fixtures, or every song listed in the file `RULES_SONGS`. */
export function loadSongs(): SongScore[] {
  const list = process.env.RULES_SONGS;
  const files: string[] = list ? JSON.parse(readFileSync(list, "utf8")) : FIXTURES;
  const songs: SongScore[] = files.map((f) => JSON.parse(readFileSync(f, "utf8")));
  // The fixtures lack per-verse music, free rhythm and own words, so give one song all three.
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
    verses: plain.verses.map((v) => ({
      ...v,
      own_words: [
        {
          parts: ["Alto", "Bass"] as PartName[],
          start_beat: 0,
          end_beat: 8,
          syllables: v.syllables.filter((s) => s.start_beat < 8).slice(1),
        },
      ],
    })),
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
