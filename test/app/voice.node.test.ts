import { expect, test } from "bun:test";
import { PitchFrameProcessor } from "../../src/web/pitch/yin.js";
import { loadOracle, random, same } from "./oracle.js";

const rust = loadOracle();

test("hears a singer exactly like the TypeScript tracker", () => {
  let voiced = 0;
  for (let seed = 1; seed <= 12; seed++) {
    const rnd = random(seed);
    const old = new PitchFrameProcessor();
    rust("mute");
    const olds: unknown[] = [];
    const calls: unknown[] = [];
    let at = 1;
    let midi = 60;
    let ref = {} as ReturnType<typeof target>;
    const target = () => ({
      activeMidis: [48, 55, 60, 64].filter(() => rnd() < 0.7),
      accompanimentGain: rnd() < 0.2 ? 0 : rnd(),
      myPartMidi: rnd() < 0.1 ? null : 60 + Math.floor(rnd() * 5),
      phraseIndex: 1,
      msSinceNoteOnset: rnd() * 300,
      msUntilNoteEnd: rnd() < 0.1 ? undefined : rnd() * 300,
      adjacentPartMidi: rnd() < 0.5 ? null : 62,
    });
    for (let i = 0; i < 4000; i++) {
      if (i % 40 === 0) {
        ref = target();
        // Notes, an octave slip, mains hum, or silence.
        midi = rnd() < 0.2 ? midi + 12 : 44 + rnd() * 30;
        if (rnd() < 0.1) midi = 69 + 12 * Math.log2(120 / 440);
      }
      at += rnd() < 0.01 ? 0.2 : 0.00533;
      const still = midi < 46.3 && midi > 46.1;
      const hz = rnd() < 0.06 ? null : 440 * 2 ** ((midi - 69 + (still ? 0 : rnd() * 0.3)) / 12);
      const detection = { hz, confidence: 0.8 + rnd() * 0.2, rms: still ? 0.01 : rnd() * 0.02 };
      const frame = old.process({
        detection,
        timestampSec: at,
        beat: i,
        ref,
        usingLoopbackAec: true,
      });
      if (frame.detectedHz) voiced++;
      olds.push(frame);
      calls.push(["hear", hz, detection.confidence, detection.rms, at, null, i, ref]);
    }
    same(olds, rust("all", ...calls), `seed ${seed}`);
  }
  expect(voiced).toBeGreaterThan(5000);
}, 60_000);
