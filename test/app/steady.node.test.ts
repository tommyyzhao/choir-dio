/**
 * Rehearses the Rust app at random and compares every answer with the last accepted run, `steady.json`.
 * That run began as the TypeScript app this one replaced, note for note. After a change on purpose:
 * look at the result on screen, then `STEADY=accept bun test test/app`.
 */
import { afterAll, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { PART_NAMES, type SongScore } from "../../src/shared/types.js";
import { loadOracle, loadSongs, random } from "./oracle.js";

const rust = loadOracle();
const songs = loadSongs();
const FILE = "test/app/steady.json";
const accepted: Record<string, string> = JSON.parse(readFileSync(FILE, "utf8"));
const now: Record<string, string> = {};
const accept = process.env.STEADY === "accept";
/** With a whole library (`RULES_SONGS`) there is no accepted run: it must only not crash. */
const compare = !accept && !process.env.RULES_SONGS;

/** Remembers all answers of one rehearsal under a name. */
function rehearsal(name: string) {
  const hash = new Bun.CryptoHasher("sha256");
  let count = 0;
  const ask = (...call: unknown[]) => {
    const answer = rust(...call);
    // Compilers differ in the last digits of a sine.
    hash.update(
      JSON.stringify(answer, (_, v) => (typeof v === "number" ? Number(v.toPrecision(7)) : v)) ??
        "",
    );
    count++;
    return answer;
  };
  const end = () => {
    now[name] = hash.digest("hex").slice(0, 16);
    expect(count).toBeGreaterThan(5);
    if (compare) expect(`${name} ${now[name]}`).toBe(`${name} ${accepted[name]}`);
  };
  return { ask, end };
}
afterAll(() => {
  if (accept) writeFileSync(FILE, `${JSON.stringify(now, null, 2)}\n`);
});

const picker =
  (rnd: () => number) =>
  <T>(list: readonly T[]) =>
    list[Math.floor(rnd() * list.length)] as T;
const numbers = (song: SongScore) =>
  song.verses.length ? song.verses.map((v) => v.verse_number) : [1];

for (const [n, song] of songs.entries()) {
  const name = `${n} ${song.slug}`;

  test(`engraves ${name}`, () => {
    const { ask, end } = rehearsal(`sheet ${name}`);
    const rnd = random(n + 1);
    const pick = picker(rnd);
    const { amen } = rust("open", song);
    const last = Math.max(...numbers(song));
    for (let i = 0; i < 12; i++) {
      const activeVerseNumber = pick(numbers(song));
      const early = song.is_strophic && activeVerseNumber < last;
      const options = {
        mode: i ? "full" : "thumbnail",
        layout: i ? "grand" : "part",
        myPart: pick(PART_NAMES),
        activeVerseNumber,
        activeVerseOnly: rnd() < 0.3,
        systemWidth: i ? pick([448, 460, 508, 559, 560, 640, 720]) : 320,
        maxBeats: early && amen < song.total_beats - 0.1 ? amen : undefined,
        repeatEnd: early,
      };
      const beats = Array.from({ length: 12 }, () => rnd() * song.total_beats);
      const hits = beats.map(() => [Math.floor(rnd() * 6), rnd() * 700]);
      const points = beats.map(() => [0, rnd() * 700, rnd() * 260]);
      ask("engrave", options, { beats, hits, points });
    }
    for (const preview of [1, 5, 99]) ask("engrave", { preview });
    end();
  });

  test(`plays ${name}`, () => {
    const { ask, end } = rehearsal(`sound ${name}`);
    const rnd = random(n * 1000 + 1);
    const pick = picker(rnd);
    rust("open", song);
    let at = 5;
    for (let step = 0; step < 80; step++) {
      const beat = rnd() * song.total_beats;
      const op = Math.floor(rnd() * 11);
      if (op < 3) ask("play", rnd() < 0.5 ? undefined : beat, at);
      else if (op === 3) ask("pause", at);
      else if (op === 4 && rnd() < 0.3) ask("stop");
      else if (op === 5) ask("seek", beat, at);
      else if (op === 6) ask("verse", pick(numbers(song)), at);
      else if (op === 7 || op === 8) {
        const loop = { startBeat: beat * 0.9, endBeat: beat * 0.9 + 1 + rnd() * 20 };
        const patch = pick<object>([
          { tempoScale: 0.5 + rnd() },
          { loop: { ...loop, phraseIndex: null } },
          { loop: null },
          { loopSong: rnd() < 0.5 },
          { countInEnabled: rnd() < 0.5 },
          { timbre: pick(["piano", "organ"]) },
          { myPart: pick(PART_NAMES) },
          { scaffoldMode: pick(["solo", "lead", "blend", "off"]) },
          { audibleParts: Object.fromEntries(PART_NAMES.map((p) => [p, rnd() < 0.7])) },
        ]);
        ask("config", patch, at);
      } else if (op === 9 && rnd() < 0.3) ask("cadence", at);
      else if (op === 10) ask("pitch", pick(PART_NAMES), beat, at);
      for (let i = Math.floor(rnd() * 80); i > 0; i--) {
        at += 0.025 + rnd() * 0.01;
        rust("tick", at);
      }
      ask("cues");
      ask("at", at);
      ask("target", beat, pick(numbers(song)));
    }
    end();
  });

  test(`grades ${name}`, () => {
    const { ask, end } = rehearsal(`grade ${name}`);
    rust("open", song);
    for (let seed = 0; seed < 6; seed++) {
      const rnd = random(n * 100 + seed);
      const pick = picker(rnd);
      const part = pick(PART_NAMES);
      const [skill, bias, silent] = [rnd() * 90, (rnd() - 0.5) * 50, rnd() * rnd()];
      const until = rnd() < 0.7 ? 1 : rnd();
      const samples: object[] = [];
      for (const note of song.parts[part]) {
        if (note.start_beat > song.total_beats * until) break;
        for (let b = 0.01; b < note.duration_beat; b += 0.06 + rnd() * 0.01) {
          const off = bias + (rnd() - 0.5) * skill * 2 + (rnd() < 0.1 ? 1200 : 0);
          samples.push({
            beat: note.start_beat + b,
            midi_target: note.midi,
            detected_hz: rnd() < silent ? null : 440 * 2 ** ((note.midi - 69 + off / 100) / 12),
            confidence: rnd() < 0.05 ? 0.4 : 0.9,
            phrase_index: note.phrase_index,
            ms_since_note_onset: b < 0.1 ? 0 : b * 600,
            is_bleed_uncertain: rnd() < 0.03,
          });
        }
      }
      const mode = pick(["solo", "lead", "blend", "off"]);
      ask(
        "grade",
        samples,
        part,
        mode,
        pick([0.7, 0.92, 1, 1.2]),
        rnd() < 0.2,
        pick(["next", null]),
      );
      ask("align", samples, part, 60 + rnd() * 100);
    }
    end();
  });

  test(`draws ${name}`, () => {
    const { ask, end } = rehearsal(`pitch ${name}`);
    const rnd = random(n * 1000 + 7);
    const pick = picker(rnd);
    const chance = (p: number) => rnd() < p;
    const roll = (...call: unknown[]) => ask("roll", ...call);
    let [at, dark, singing, midi, speed] = [1 + rnd() * 1000, chance(0.5), false, 60, 1.5];
    const state = {
      currentBeat: 0,
      myPart: pick(PART_NAMES),
      zoomMode: "my-part",
      activeVerseNumber: numbers(song)[0] as number,
      activePhraseIndex: 0,
      loop: null as null | { startBeat: number; endBeat: number; phraseIndex: null },
      loopSong: false,
      countInBeatsRemaining: 0,
      isPlaying: false,
    };
    const render = () => roll("render", state, at, dark);
    const push = () => {
      const beat = Math.max(0, state.currentBeat - rnd() * 0.2);
      const note = song.parts[state.myPart].find(
        (x) => beat < x.start_beat + x.duration_beat && beat >= x.start_beat,
      );
      if (chance(0.04))
        midi = (note?.midi ?? 60) + pick([0, 0, 0, 0.5, -0.6, 1.1, 3, -12, 12, -24]);
      const midiFloat = chance(0.05) ? null : midi + (rnd() - 0.5) * pick([0.1, 0.3, 1]);
      const targetMidi = note?.midi ?? null;
      const centsDelta =
        midiFloat === null || targetMidi === null
          ? null
          : ((((midiFloat - targetMidi + 6) % 12) + 12) % 12) * 100 - 600;
      const isBleedUncertain = chance(0.05);
      const off = Math.abs(centsDelta ?? 0);
      const heard = off <= 40 ? "in-pocket" : off <= 75 ? "drift" : "off-pitch";
      const zone = centsDelta === null || isBleedUncertain ? "uncertain" : heard;
      const pitch = { midiFloat, targetMidi, centsDelta, zone, isBleedUncertain };
      roll("push", { beat, ...pitch, isOnsetGrace: chance(0.1) }, state.isPlaying, at);
    };
    roll("new");
    render();
    roll("open", song);
    for (let step = 0; step < 60; step++) {
      const op = Math.floor(rnd() * 19);
      if (op < 3) {
        state.isPlaying = !state.isPlaying;
        state.countInBeatsRemaining = state.isPlaying && chance(0.4) ? 1 + rnd() * 3 : 0;
      } else if (op === 3) state.currentBeat = rnd() * song.total_beats;
      else if (op === 4) state.myPart = pick(PART_NAMES);
      else if (op === 5) state.zoomMode = pick(["my-part", "full-satb"]);
      else if (op === 6) dark = !dark;
      else if (op === 7) state.loopSong = !state.loopSong;
      else if (op === 8) {
        const startBeat = rnd() * song.total_beats;
        const loop = { startBeat, endBeat: startBeat + 1 + rnd() * 12, phraseIndex: null };
        state.loop = chance(0.5) ? null : loop;
      } else if (op === 9) state.activeVerseNumber = pick(numbers(song));
      else if (op === 10)
        roll("resize", 120 + rnd() * 1500, 120 + rnd() * 700, pick([1, 2, 3, 1.5]));
      else if (op === 11) speed = pick([0.3, 1, 1.5, 2, 4]);
      else if (op === 12) {
        const phrase = pick(song.phrases).index;
        roll("ratio", phrase, state.myPart);
        roll("golden", phrase);
      } else if (op === 13) roll(pick(["ungold", "clear", "clear ink", "reset marker"]));
      else if (op === 14) {
        state.currentBeat = rnd() * 0.1;
        roll("wrap");
      } else if (op < 17) {
        // A drag or a tap, sometimes with a second finger.
        let x = 50 + rnd() * 300;
        roll("down", x, 1, state.currentBeat);
        for (let i = Math.floor(rnd() * 8); i > 0; i--) {
          x += (rnd() - 0.5) * pick([4, 120]);
          roll("move", x, chance(0.1) ? 2 : 1);
          at += 0.016;
          render();
        }
        if (chance(0.15)) roll("cancel", 1);
        else state.currentBeat = roll("up", x, 1, rnd() * 390) ?? state.currentBeat;
      } else singing = !singing;
      for (let f = Math.floor(rnd() * (state.isPlaying ? 40 : 6)); f >= 0; f--) {
        const dt = chance(0.02) ? 0.3 + rnd() * 0.5 : 1 / 60 + (rnd() - 0.5) * 0.004;
        at += dt;
        if (state.countInBeatsRemaining > 0)
          state.countInBeatsRemaining = Math.max(0, state.countInBeatsRemaining - dt * speed);
        else if (state.isPlaying) state.currentBeat += dt * speed;
        if (state.loop && state.currentBeat > state.loop.endBeat)
          state.currentBeat = state.loop.startBeat;
        if (state.currentBeat > song.total_beats) state.currentBeat = 0;
        const { currentBeat: beat } = state;
        const inside = (p: SongScore["phrases"][0]) => beat >= p.start_beat && beat < p.end_beat;
        state.activePhraseIndex = Math.max(0, song.phrases.findIndex(inside));
        for (let i = singing ? Math.floor(rnd() * 4) : 0; i > 0; i--) push();
        render();
      }
    }
    end();
  });
}

test("hears a singer", () => {
  const { ask, end } = rehearsal("voice");
  for (let seed = 1; seed <= 4; seed++) {
    const rnd = random(seed);
    rust("mute");
    let [at, midi, ref] = [1, 60, {}];
    for (let i = 0; i < 4000; i++) {
      if (i % 40 === 0) {
        ref = {
          activeMidis: [48, 55, 60, 64].filter(() => rnd() < 0.7),
          accompanimentGain: rnd() < 0.2 ? 0 : rnd(),
          myPartMidi: rnd() < 0.1 ? null : 60 + Math.floor(rnd() * 5),
          phraseIndex: 1,
          msSinceNoteOnset: rnd() * 300,
          msUntilNoteEnd: rnd() < 0.1 ? undefined : rnd() * 300,
          adjacentPartMidi: rnd() < 0.5 ? null : 62,
        };
        // Notes, an octave slip, mains hum, or silence.
        midi = rnd() < 0.2 ? midi + 12 : 44 + rnd() * 30;
        if (rnd() < 0.1) midi = 69 + 12 * Math.log2(120 / 440);
      }
      at += rnd() < 0.01 ? 0.2 : 0.00533;
      const still = midi < 46.3 && midi > 46.1;
      const hz = rnd() < 0.06 ? null : 440 * 2 ** ((midi - 69 + (still ? 0 : rnd() * 0.3)) / 12);
      ask("hear", hz, 0.8 + rnd() * 0.2, still ? 0.01 : rnd() * 0.02, at, null, i, ref);
    }
  }
  end();
});

test("keys, clefs and colours", () => {
  const { ask, end } = rehearsal("signs");
  const modes = ["major", "minor", "aeolian", "dorian", "phrygian", "lydian", "mixolydian"];
  for (let tonic = 0; tonic < 12; tonic++)
    for (const mode of modes) ask("engrave", { tonic, mode });
  for (const part of PART_NAMES) {
    for (const layout of ["part", "grand"]) ask("engrave", { clefOf: part, layout });
    for (const dark of [false, true]) ask("roll", "colors", part, dark);
  }
  end();
});
