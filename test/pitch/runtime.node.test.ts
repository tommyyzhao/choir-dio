import { expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { melody, PilotScore } from "../../tools/pitch-bench/pilot-score";
import { CaptureClock } from "../reference/pitch/clock";
import { WorkletPitchTracker } from "../reference/pitch/tracker";
import { PitchFrameProcessor } from "../reference/pitch/yin";
import { YinWorkletProcessor } from "../reference/pitch/yin-worklet";

const load = (path: string) => new WebAssembly.Module(new Uint8Array(readFileSync(path)));
const kernel = load("src/web/pitch/yin.wasm");
/** For browsers without SIMD. */
const plain = load("src/web/pitch/yin-plain.wasm");
function withClock(sr: number, run: () => void) {
  const clock = globalThis as typeof globalThis & { sampleRate?: number; currentFrame?: number };
  const { sampleRate, currentFrame } = clock;
  try {
    clock.sampleRate = sr;
    clock.currentFrame = 12345;
    run();
  } finally {
    if (sampleRate === undefined) delete clock.sampleRate;
    else clock.sampleRate = sampleRate;
    if (currentFrame === undefined) delete clock.currentFrame;
    else clock.currentFrame = currentFrame;
  }
}
function stream(sr: number, blocks: number[], simd: boolean, module = kernel) {
  const node = new YinWorkletProcessor({
    processorOptions: { hopSize: 256, kernel: simd ? module : undefined },
  });
  expect(node.usingSimd).toBe(simd);
  const readings: number[] = [];
  node.port.postMessage = (batch: Float64Array) => {
    readings.push(...batch);
  };
  const input = Float32Array.from({ length: 32768 }, (_, i) => {
    const phase = (2 * Math.PI * i * ([55, 110, 220, 440][Math.floor(i / 8192)] as number)) / sr;
    return 0.12 * Math.sin(phase) + 0.04 * Math.sin(2 * phase) + 0.02;
  });
  input[254] = Number.NaN;
  input[534] = Number.POSITIVE_INFINITY;
  // The Rust detector hears 32 samples late, so that its echo filter keeps up.
  if (!simd) {
    input.copyWithin(32, 0);
    input.fill(0, 0, 32);
  }
  for (let i = 0, k = 0; i < input.length; k++) {
    Object.assign(globalThis, { currentFrame: 12345 + i });
    const data = input.subarray(i, i + (blocks[k % blocks.length] as number));
    node.process([[new Float32Array(data.length), data]], [], {});
    i += data.length;
  }
  return readings;
}
for (const rate of [44100, 48000])
  it(`matches the reference and timestamps each center at ${rate} Hz`, () =>
    withClock(rate, () => {
      const rust = stream(rate, [128], true);
      expect(stream(rate, [63, 192, 1, 750, 128, 512], true)).toEqual(rust);
      const slow = stream(rate, [128], true, plain);
      expect(slow.length).toBe(rust.length);
      for (const [i, value] of slow.entries()) expect(value || 0).toBeCloseTo(rust[i] || 0, 2);
      const ts = stream(rate, [63, 192, 1, 750, 128, 512], false);
      expect(ts.length).toBe(120 * 4);
      expect(rust.length).toBe(ts.length);
      for (let i = 0; i < rust.length; i += 4) {
        expect(rust[i + 3]).toBe((12345 + 992 + 256 * (i / 4)) / rate);
        expect(ts[i + 3]).toBe((12345 + 1024 + 256 * (i / 4)) / rate);
        expect(rust[i] || 0).toBeCloseTo(ts[i] || 0, 2);
        expect(rust[i + 1]).toBeCloseTo(ts[i + 1] as number, 4);
        expect(rust[i + 2]).toBeCloseTo(ts[i + 2] as number, 6);
      }
    }));
it("falls back on unsupported rates, custom gating and incompatible modules", () => {
  withClock(96000, () =>
    expect(new YinWorkletProcessor({ processorOptions: { hopSize: 256, kernel } }).usingSimd).toBe(
      false,
    ),
  );
  withClock(48000, () => {
    const empty = new WebAssembly.Module(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0));
    for (const override of [
      { kernel: empty },
      { confidenceGate: 0.85 },
      { hopSize: 512 },
      { rmsGate: 0.1 },
    ]) {
      expect(
        new YinWorkletProcessor({ processorOptions: { hopSize: 256, kernel, ...override } })
          .usingSimd,
      ).toBe(false);
    }
  });
});
it("smooths independent clock jitter, rebases after interruptions and resets cleanly", () => {
  const clock = new CaptureClock();
  expect(clock.map(1, 1.03, 4.03)).toBeCloseTo(4);
  expect(clock.map(1.005, 1.04, 4.036)).toBeCloseTo(4.005, 3);
  expect(clock.map(1, 1.04, 4.036)).toBeGreaterThan(4);
  expect(clock.map(2, 2.03, 2.03)).toBeCloseTo(2);
  clock.reset();
  expect(clock.map(0.1, 0.13, 0.13)).toBeCloseTo(0.1);
});
const ref = {
  myPartMidi: 57,
  activeMidis: [],
  phraseIndex: 0,
  accompanimentGain: 0,
  msSinceNoteOnset: 300,
};
it("attributes each sample before display and scoring, ignoring obsolete frames", () => {
  const t = new WorkletPitchTracker();
  t.resolveTarget = (center) => {
    if (center < 1) return false;
    t.updateTarget(center * 2, { ...ref, myPartMidi: center >= 1.04 ? 62 : 57 });
    return true;
  };
  const delivered: number[] = [];
  t.onFrame((f) => delivered.push(f.beat));
  for (const timestampSec of [0.98, 1, 1.02, 1.04])
    t.ingestWorkletReading({ timestampSec, hz: 220, confidence: 0.99, rms: 0.1 });
  expect(delivered).toEqual([2, 2.04, 2.08]);
  expect(t.getRecordedSamples().map((s) => [s.beat, s.midi_target])).toEqual([
    [2, 57],
    [2.04, 57],
    [2.08, 62],
  ]);
});
it("rejects quiet mains hum, preserves nearby bass and accepts a sustained octave", () => {
  const p = new PitchFrameProcessor();
  const play = (hz: number, i: number, rms = 0.012) =>
    p.processFields(hz, 0.99, rms, (i * 256) / 48000, 1, ref, false).detectedHz;
  for (let i = 0; i < 120; i++) expect(play(120, i)).toBeNull();
  expect(play(123.47, 120)).toBeCloseTo(123.47, 1);
  for (let i = 121; i < 160; i++) play(123.47, i);
  for (let i = 160; i < 167; i++) expect(play(246.94, i)).toBeNull();
  for (let i = 167; i < 180; i++) play(246.94, i);
  expect(play(246.94, 180)).toBeCloseTo(246.94, 1);
});
it("keeps missed beats in the pilot denominator, with no octave forgiveness", () => {
  const score = new PilotScore();
  for (const [i, note] of melody.entries()) {
    for (let j = 0; j < 100; j++)
      score.observe(i + j / 100, i === 1 ? null : 57 + note + (i === 2 ? 12 : 0), 57);
  }
  expect(score.summary()).toMatchObject({ total: 60, voiced: 50, within: 40, median: 0 });
});
