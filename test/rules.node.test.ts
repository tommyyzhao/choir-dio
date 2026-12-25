import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { PartName, type SongScore } from "../src/shared/types.js";
import { validate } from "../tools/rules.js";

// In the order of the accepted result below.
const songs: SongScore[] = ["old-hundredth", "if-ye-love-me", "o-come-o-come-emmanuel"].map(
  (name) => JSON.parse(readFileSync(`fixtures/${name}.json`, "utf8")),
);
// The fixtures lack per-verse music, free rhythm and own words, so give one song all three.
const plain = songs.find((s) => s.verses.length > 1 && s.is_strophic) as SongScore;
songs.push({
  ...plain,
  bar_starts: Array.from(
    { length: Math.ceil((plain.total_beats - plain.pickup_beats) / plain.beats_per_measure) },
    (_, bar) => plain.pickup_beats + bar * plain.beats_per_measure,
  ),
  verse_music: [{ verses: [2], parts: { ...plain.parts, Alto: plain.parts.Soprano } }],
  verses: plain.verses.map((v) => ({
    ...v,
    own_words: [
      {
        parts: [PartName.Alto, PartName.Soprano],
        start_beat: 0,
        end_beat: 8,
        syllables: v.syllables.filter((s) => s.start_beat < 8).slice(1),
      },
    ],
  })),
});
// Faults that random damage never produced.
songs.push(
  { ...plain, beats_per_measure: 6, beat_unit: 8, default_bpm: 120 },
  { ...plain, parts: { ...plain.parts, Alto: [], Tenor: plain.parts.Soprano } },
  {
    ...plain,
    verses: [
      { verse_number: 1, syllables: [] },
      { verse_number: 2, syllables: (plain.verses[0]?.syllables ?? []).slice(0, 2) },
    ],
  },
);
setDefaultTimeout(60_000); // hundreds of songs, sometimes on a busy machine
const ROUNDS = 400;

// Mulberry32, so every run breaks the songs in the same ways.
let seed = 7;
function random(): number {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)] as T;

const SHIFTS = [-100, -7, -1, -0.5, -0.03, 0.01, 0.03, 1 / 3, 0.5, 1, 5, 12, 100];

/** Breaks one random value somewhere inside `root`. */
function mutate(root: object): void {
  let node = root as Record<string, unknown>;
  let key = pick(Object.keys(node));
  while (Object.keys(node[key] ?? {}).length > 0 && typeof node[key] === "object") {
    if (Array.isArray(node[key]) && random() < 0.15) break;
    node = node[key] as Record<string, unknown>;
    key = pick(Object.keys(node));
  }
  const value = node[key];
  const roll = random();
  if (roll < 0.02) node[key] = null;
  else if (roll < 0.04) delete node[key];
  else if (typeof value === "number") node[key] = value + pick(SHIFTS);
  else if (typeof value === "boolean") node[key] = !value;
  else if (typeof value === "string") node[key] = pick(["", "  ", "É ü", `${value} x`]);
  else if (Array.isArray(value) && value.length > 0) {
    const at = Math.floor(random() * value.length);
    const item = structuredClone(value[at]);
    pick([
      () => value.splice(at, 1),
      () => value.splice(at, 0, item),
      () => value.push(item),
      () => value.splice(at),
    ])();
  }
}

/** The answer as JSON without empty fields, or "rejected". */
function answer(run: () => unknown): string {
  try {
    return JSON.stringify(run(), (_, v) => (v === null ? undefined : v));
  } catch {
    return "rejected";
  }
}

test("the example songs have no errors", () => {
  for (const song of songs.slice(0, 3)) expect(validate(song).error_count).toBe(0);
});

test("finds the same faults as before in songs whole and broken", () => {
  const hash = new Bun.CryptoHasher("sha256");
  const codes = new Set<string>();
  for (let i = 0; i < songs.length + ROUNDS; i++) {
    const song = structuredClone(songs[i] ?? pick(songs));
    if (i >= songs.length) for (let n = pick([1, 1, 2, 4]); n > 0; n--) mutate(song);
    const found = answer(() => validate(song));
    hash.update(found);
    if (found !== "rejected") for (const { code } of JSON.parse(found).issues) codes.add(code);
  }
  expect(codes.size).toBeGreaterThan(20);
  // Accepted on 2026-12-24 from the BAML rules that these replaced. Change it only with a rule.
  expect(hash.digest("hex")).toBe(
    "dbaf6f972b52f4681366051081b46343497d26b4ea92f2e4536695f3a6ecbf11",
  );
});
