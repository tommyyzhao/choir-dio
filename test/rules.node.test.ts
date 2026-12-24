import { describe, expect, it, setDefaultTimeout } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import type { PracticeRunInput, SongScore, SongSummary } from "../src/shared/baml.js";
import { PartName } from "../src/shared/baml.js";
import { bamlNode } from "../src/shared/baml-node.js";
import { createRules } from "../src/shared/rules.js";

const rules = createRules(new WebAssembly.Module(readFileSync("src/worker/rules.wasm")));
const files: string[] = process.env.RULES_SONGS
  ? JSON.parse(readFileSync(process.env.RULES_SONGS, "utf8"))
  : readdirSync("fixtures")
      .filter((f) => f.endsWith(".json"))
      .map((f) => `fixtures/${f}`);
const songs: SongScore[] = files.map((f) => JSON.parse(readFileSync(f, "utf8")));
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
setDefaultTimeout(60_000); // thousands of comparisons, sometimes on a busy machine
const ROUNDS = Number(process.env.RULES_ROUNDS ?? 400);

// Mulberry32, so every run breaks the songs in the same ways.
let seed = Number(process.env.RULES_SEED ?? 7);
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

const summaries = (): SongSummary[] =>
  songs.map((s, i) => ({
    ...bamlNode.summarizeSongSync(s),
    services: pick([null, "Advent 2", "Trinity 17 · All Saints' Day"]),
    version: i,
  }));

describe("Rust rules match BAML", () => {
  it("validates and summarizes songs, whole and broken", () => {
    const codes = new Set<string>();
    let rejected = 0;
    for (let i = 0; i < songs.length + ROUNDS; i++) {
      const song = structuredClone(songs[i] ?? pick(songs));
      if (i >= songs.length) for (let n = pick([1, 1, 2, 4]); n > 0; n--) mutate(song);
      const expected = answer(() => bamlNode.validateSongScoreSync(song));
      expect(answer(() => rules.validateSongScore(song))).toBe(expected);
      expect(answer(() => rules.summarizeSong(song, "k", 3))).toBe(
        answer(() => bamlNode.summarizeSongSync(song, { r2Key: "k", version: 3 })),
      );
      if (expected === "rejected") rejected++;
      else for (const issue of JSON.parse(expected).issues) codes.add(issue.code);
    }
    if (process.env.RULES_REPORT) console.log(rejected, "rejected;", [...codes].sort().join(" "));
    expect(codes.size).toBeGreaterThan(20);
    expect(rejected).toBeGreaterThan(0);
  });

  it("scores runs", () => {
    for (let i = 0; i < ROUNDS; i++) {
      const song = pick(songs);
      const run: PracticeRunInput = {
        song_slug: song.slug,
        part: pick(Object.values(PartName)),
        mic_enabled: random() < 0.9,
        accuracy_pct: pick([null, 0, 49.95, 71.25, 100]),
        phrase_scores: song.phrases.slice(0, pick([0, 1, 3, 99])).map((p) => {
          const voiced = pick([0, 1, 7, 40]);
          return {
            phrase_index: p.index,
            section_name: pick([p.section_name ?? null, null, " "]),
            accuracy_pct: pick([0, 33.3, 50, 87.5]),
            voiced_frames: voiced,
            in_pocket_frames: Math.floor(random() * (voiced + 1)),
            mean_abs_cents: pick([10, 25.5, 60]),
          };
        }),
        weakest_phrase_idx: pick([null, 0, 2, 500]),
        tempo_scale: 1,
        completed_at: null,
      };
      if (random() < 0.2) mutate(run);
      const best = pick([null, 0, 50, 71.3, 100]);
      expect(answer(() => rules.computeRecap(run, song.phrases, best))).toBe(
        answer(() => bamlNode.computeRecapSync(run, song.phrases, best)),
      );
      const hz = pick([0, -1, 27.5, 440, 1800]) * (1 + random());
      const midi = Math.floor(random() * 128);
      // log2 of the two maths libraries differs in the last digits.
      expect(rules.cents(hz, midi)).toBeCloseTo(
        bamlNode.octaveEquivalentCentsDeltaSync(hz, midi),
        9,
      );
    }
  });

  it("counts the pulse and ranks searches", () => {
    for (let i = 0; i < 50; i++) {
      const counts = Array.from({ length: pick([0, 1, 4, 6]) }, () => ({
        part: pick(Object.values(PartName)),
        count: pick([-2, 0, 1, 12]),
      }));
      expect(answer(() => rules.homePulse("s", "Señor", counts))).toBe(
        answer(() => bamlNode.aggregateHomePulseSync("s", "Señor", counts)),
      );
    }
    const list = summaries();
    const words = list.flatMap((s) => `${s.title} ${s.tune_name} ${s.composer}`.split(" "));
    for (let i = 0; i < ROUNDS / 4; i++) {
      const query = pick(["", "  ", "ADVENT", "o", pick(words), `${pick(words)}  ${pick(words)}`]);
      expect(answer(() => rules.searchSongs(list, query))).toBe(
        answer(() => bamlNode.searchSongsSync(list, query)),
      );
    }
  });
});
