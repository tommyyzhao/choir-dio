import { expect, test } from "bun:test";
import { PART_NAMES, type ScaleMode, type SongScore } from "../../src/shared/baml.js";
import { findAmenCodaStartBeat } from "../../src/web/audio/engine.js";
import {
  clefForPart,
  type EngravedSheet,
  type EngraveOptions,
  engraveSheetMusic,
  formatVersePreview,
  lyricAt,
  resolveKeySignature,
} from "../../src/web/notation/engraver.js";
import { loadOracle, loadSongs, random, same } from "./oracle.js";

const rust = loadOracle();

/** The TypeScript sheet without what no screen reads, and with its missing flags spelled out. */
function shape(sheet: EngravedSheet) {
  const { mode, myPart, beatToPosition, hitTestBeat, keySig, systems, ...rest } = sheet;
  const { label, ...key } = keySig;
  return {
    ...rest,
    keySig: key,
    systems: systems.map(({ index, keySigWidth, ...s }) => ({
      ...s,
      measures: s.measures.map(({ showBarlineAfter, ...m }) => m),
      staves: s.staves.map(({ id, topY, ...t }) => t),
      notes: s.notes.map(
        ({ id, staffId, durationBeat, midi, diatonicStep, articulated, stemY1, ...n }) => ({
          ...n,
          sharesHead: n.sharesHead ?? false,
        }),
      ),
      rests: s.rests.map(({ staffId, ...r }) => r),
      beams: s.beams.map(({ staffId, stemUpdates, ...b }) => b),
      lyrics: s.lyrics.map((l) => ({ ...l, isVerseNumber: l.isVerseNumber ?? false })),
    })),
  };
}

/** Short notes, clashes, repeats, gaps and accidentals, which the real songs seldom or never have. */
function scrambled(base: SongScore, seed: number): SongScore {
  const rnd = random(seed);
  const pick = <T>(list: readonly T[]) => list[Math.floor(rnd() * list.length)] as T;
  const total = 32;
  const line = (middle: number) => {
    const notes: SongScore["parts"]["Alto"] = [];
    let midi = middle;
    for (let at = 0; at < total; ) {
      const duration_beat = pick([0.25, 0.5, 0.5, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6]);
      if (rnd() < 0.6) midi = middle + Math.floor(rnd() * 25) - 12;
      if (rnd() > 0.1) {
        const articulated = rnd() < 0.7;
        notes.push({ start_beat: at, duration_beat, midi, articulated, phrase_index: 0 });
      }
      at += duration_beat;
    }
    return notes;
  };
  const Soprano = line(70);
  // Mostly with the Soprano, so heads are shared and 2nds clash; sometimes in unison throughout.
  const apart = rnd() < 0.3 ? 0 : 0.4;
  const Alto = Soprano.map((n) => (rnd() < apart ? { ...n, midi: n.midi - pick([1, 2, 5]) } : n));
  return {
    ...base,
    slug: `scrambled-${seed}`,
    key_tonic_pc: Math.floor(rnd() * 12),
    mode: pick(["major", "minor", "dorian"]) as ScaleMode,
    beats_per_measure: pick([3, 4, 6]),
    beat_unit: pick([4, 8]),
    pickup_beats: pick([0, 1]),
    bar_starts: null,
    verse_music: null,
    total_beats: total,
    parts: { Soprano, Alto, Tenor: line(pick([55, 64])), Bass: line(48) },
    phrases: ["Verse", "Verse", " ", "Amen "].map((section_name, index) => ({
      ...(base.phrases[0] as SongScore["phrases"][number]),
      index,
      section_name,
      start_beat: index * 8,
      end_beat: index * 8 + 8,
    })),
    verses: base.verses.map((v) => ({
      ...v,
      syllables: v.syllables
        .slice(0, 48)
        .map((s, i) => ({ ...s, start_beat: i * pick([0.5, 0.75]) })),
    })),
  };
}

/** What the screens ask for: song cards, then the stage at its range of widths. */
function choices(song: SongScore, rnd: () => number, count: number): EngraveOptions[] {
  const pick = <T>(list: readonly T[]) => list[Math.floor(rnd() * list.length)] as T;
  const numbers = song.verses.map((v) => v.verse_number);
  const last = Math.max(1, ...numbers);
  const coda = findAmenCodaStartBeat(song);
  const stage = (): EngraveOptions => {
    const activeVerseNumber = pick(numbers.length ? numbers : [1]);
    const early = song.is_strophic && numbers.length > 1 && activeVerseNumber < last;
    return {
      mode: "full",
      layout: rnd() < 0.8 ? "grand" : "part",
      myPart: pick(PART_NAMES),
      activeVerseNumber,
      activeVerseOnly: rnd() < 0.3,
      systemWidth: pick([448, 460, 508, 559, 560, 640, 720]),
      maxBeats: early && coda < song.total_beats - 0.1 ? coda : undefined,
      repeatEnd: early,
    };
  };
  const card: EngraveOptions = {
    mode: "thumbnail",
    layout: "part",
    myPart: pick(PART_NAMES),
    systemWidth: 320,
  };
  return [card, ...Array.from({ length: count }, stage)];
}

test("engraves exactly like the TypeScript", () => {
  const real = loadSongs();
  const songs = [
    ...real,
    ...[1, 2, 3, 4, 5, 6].map((seed) => scrambled(real[0] as SongScore, seed)),
  ];
  const count = real.length > 20 ? 6 : 10;
  let sheets = 0;
  let probes = 0;
  const seen = { beams: 0, ties: 0, rests: 0, sharesHead: 0, lyrics: 0 };
  for (const [n, song] of songs.entries()) {
    rust("open", song);
    const rnd = random(n + 1);
    const cases = choices(song, rnd, count).map((options) => {
      const old = engraveSheetMusic(song, options);
      const beats = [-1, 0, song.total_beats, song.total_beats + 1];
      for (const s of old.systems) beats.push(s.startBeat, s.endBeat - 0.0005);
      for (let i = 0; i < 8; i++) beats.push(rnd() * song.total_beats);
      const hits = Array.from({ length: 12 }, () => [
        Math.floor(rnd() * (old.systems.length + 1)),
        rnd() * (old.width + 40) - 20,
      ]);
      const points = old.systems.flatMap((s, i) =>
        Array.from({ length: 4 }, () => {
          const word = s.lyrics[Math.floor(rnd() * s.lyrics.length)];
          return [
            i,
            (word?.x ?? 0) + rnd() * 40 - 20,
            (word?.y ?? s.y + s.height) + rnd() * 20 - 14,
          ];
        }),
      );
      return { options, old, ask: { beats, hits, points } };
    });
    const answers = rust("all", ...cases.map((c) => ["engrave", c.options, c.ask]));
    for (const [i, { options, old, ask }] of cases.entries()) {
      const at = `${song.slug} ${JSON.stringify(options)}`;
      const mine = answers[i];
      same(shape(old), mine.sheet, at);
      same(
        ask.beats.map((b) => old.beatToPosition(b)),
        mine.positions,
        `${at} positions`,
      );
      same(
        ask.hits.map(([s, x]) => old.hitTestBeat(s as number, x as number)),
        mine.hits,
        `${at} hits`,
      );
      same(
        ask.points.map(([s, x, y]) => {
          const system = old.systems[s as number];
          const word = system && lyricAt(system, x as number, y as number);
          return word ? system.lyrics.indexOf(word) : null;
        }),
        mine.words,
        `${at} words`,
      );
      sheets++;
      probes += ask.beats.length + ask.hits.length + ask.points.length;
      for (const s of old.systems) {
        seen.beams += s.beams.length;
        seen.ties += s.ties.length;
        seen.rests += s.rests.length;
        seen.lyrics += s.lyrics.length;
        seen.sharesHead += s.notes.filter((note) => note.sharesHead).length;
      }
    }
    for (const words of [1, 5, 99]) {
      same(
        song.verses.map((v) => formatVersePreview(v, words)),
        rust("engrave", { preview: words }),
        `${song.slug} preview`,
      );
    }
  }
  console.log(`${songs.length} songs, ${sheets} sheets, ${probes} probes`, seen);
  for (const found of Object.values(seen)) expect(found).toBeGreaterThan(0);
}, 120_000);

test("reads keys and clefs like the TypeScript", () => {
  const modes = ["major", "minor", "aeolian", "dorian", "phrygian", "lydian", "mixolydian"];
  for (let tonic = -12; tonic < 24; tonic++) {
    for (const mode of modes) {
      const { label, ...old } = resolveKeySignature(tonic, mode as ScaleMode);
      same(old, rust("engrave", { tonic, mode }), `${tonic} ${mode}`);
    }
  }
  for (const part of PART_NAMES) {
    for (const layout of ["part", "grand"] as const) {
      const { staffId, ...old } = clefForPart(part, layout);
      const staff = staffId === "lower" ? 1 : 0;
      same({ ...old, staff }, rust("engrave", { clefOf: part, layout }), `${part} ${layout}`);
    }
  }
});
