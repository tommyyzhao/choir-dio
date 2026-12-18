import { describe, expect, it } from "bun:test";
import { YinDetector } from "../../src/web/pitch/yin.js";

const WIN = 2048;

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Harmonic tone with optional ±cents vibrato and white noise; returns frame + mean f0. */
function tone(sr: number, f0: number, amps: number[], r: () => number, noise = 0, vibCents = 0) {
  const frame = new Float32Array(WIN);
  const t0 = r() * 2;
  let ph = r() * 6.28;
  let fsum = 0;
  for (let i = 0; i < WIN; i++) {
    const f = f0 * 2 ** ((vibCents * Math.sin(2 * Math.PI * 5.5 * (t0 + i / sr))) / 1200);
    fsum += f;
    let v = 0;
    for (let h = 0; h < amps.length; h++)
      if ((h + 1) * f < sr / 2) v += (amps[h] as number) * Math.sin((h + 1) * ph);
    frame[i] = v + noise * Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());
    ph += (2 * Math.PI * f) / sr;
  }
  return { frame, truth: fsum / WIN };
}

const cents = (a: number, b: number) => 1200 * Math.log2(a / b);

describe("YinDetector accuracy + cost guard", () => {
  for (const sr of [48_000, 44_100]) {
    it(`tracks a 56–1380 Hz harmonic sweep within ±5¢ with no octave errors @${sr}`, () => {
      const det = new YinDetector({ windowSamples: WIN });
      const r = rng(7);
      for (let k = 0; k < 120; k++) {
        const f0 = 56 * (1380 / 56) ** (k / 119);
        const { frame } = tone(sr, f0, [0.3, 0.15, 0.075, 0.035], r);
        const hz = det.detect(frame, sr).hz;
        expect(hz).not.toBeNull();
        expect(Math.abs(cents(hz as number, f0))).toBeLessThan(5);
      }
    });
  }

  it("stays within 40¢ of a noisy (10 dB SNR) vibrato voice and never jumps an octave", () => {
    const det = new YinDetector({ windowSamples: WIN });
    const r = rng(11);
    const amps = Array.from({ length: 10 }, (_, h) => 0.25 / (h + 1) ** 1.2);
    const noise = Math.sqrt(amps.reduce((s, a) => s + (a * a) / 2, 0)) / Math.sqrt(10);
    for (let k = 0; k < 150; k++) {
      const { frame, truth } = tone(48_000, 80 * (1000 / 80) ** (k / 149), amps, r, noise, 50);
      const hz = det.detect(frame, 48_000).hz;
      expect(hz).not.toBeNull();
      expect(Math.abs(cents(hz as number, truth))).toBeLessThan(40);
    }
  });

  it("does not report the octave of a weak fundamental", () => {
    const det = new YinDetector({ windowSamples: WIN });
    const r = rng(3);
    for (let k = 0; k < 60; k++) {
      const f0 = 80 * 10 ** (k / 59);
      const { frame } = tone(48_000, f0, [0.03, 0.3, 0.2, 0.1, 0.05], r, 0.005);
      expect(Math.abs(cents(det.detect(frame, 48_000).hz as number, f0))).toBeLessThan(5);
    }
  });

  it("gates silence, low noise and DC offset", () => {
    const det = new YinDetector({ windowSamples: WIN });
    const r = rng(5);
    for (const make of [
      () => 0,
      () => 0.002 * (r() - 0.5) * 3.4,
      () => 0.05 + 0.001 * (r() - 0.5),
    ]) {
      const frame = Float32Array.from({ length: WIN }, make);
      expect(det.detect(frame, 48_000).hz).toBeNull();
    }
  });

  it("costs well under the old O(N²) ~0.45 ms/hop (median after warmup)", () => {
    const det = new YinDetector({ windowSamples: WIN });
    const { frame } = tone(48_000, 220, [0.3, 0.15], rng(1));
    const out = { hz: null as number | null, confidence: 0, rms: 0 };
    for (let i = 0; i < 300; i++) det.detectInto(frame, 48_000, out);
    const t: number[] = [];
    for (let i = 0; i < 301; i++) {
      const a = performance.now();
      det.detectInto(frame, 48_000, out);
      t.push(performance.now() - a);
    }
    t.sort((a, b) => a - b);
    // ponytail: wall-clock guard, loose (old impl ≈0.45 ms on M-series, new ≈0.02 ms).
    expect(t[150] as number).toBeLessThan(0.15);
  });
});
