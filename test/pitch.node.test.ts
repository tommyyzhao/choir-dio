/** The shipped pitch detector, fed made-up voices. Both builds: with SIMD, and for older iPads. */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { random } from "./app/oracle.js";

const cents = (a: number, b: number) => 1200 * Math.log2(a / b);
const LENGTH = 6144;

/** A voice of overtones `amps`, with vibrato in cents and noise. */
function voice(
  rate: number,
  f0: number,
  amps: number[],
  rnd: () => number,
  noise = 0,
  vibrato = 0,
) {
  let phase = rnd() * 6.28;
  const start = rnd() * 2;
  return Float32Array.from({ length: LENGTH }, (_, i) => {
    const f = f0 * 2 ** ((vibrato * Math.sin(2 * Math.PI * 5.5 * (start + i / rate))) / 1200);
    phase += (2 * Math.PI * f) / rate;
    const tone = amps.reduce(
      (sum, a, h) => sum + ((h + 1) * f < rate / 2 ? a * Math.sin((h + 1) * phase) : 0),
      0,
    );
    return tone + noise * Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
  });
}

for (const file of ["yin.wasm", "yin-plain.wasm"]) {
  const module = new WebAssembly.Module(readFileSync(`src/web/pitch/${file}`));
  /** The last pitch heard, 0 for none. */
  const hear = (rate: number, sound: Float32Array) => {
    const kernel = new WebAssembly.Instance(module).exports as unknown as {
      memory: WebAssembly.Memory;
      init(rate: number): number;
      result(): number;
      push(): number;
    };
    const input = new Float32Array(kernel.memory.buffer, kernel.init(rate), 128);
    const result = new Float64Array(kernel.memory.buffer, kernel.result(), 4);
    let hz = Number.NaN;
    for (let i = 0; i + 128 <= sound.length; i += 128) {
      input.set(sound.subarray(i, i + 128));
      if (kernel.push()) hz = result[0] as number;
    }
    return hz;
  };

  for (const rate of [48_000, 44_100]) {
    test(`${file} at ${rate}: every voice within 5 cents, never an octave off`, () => {
      const rnd = random(7);
      for (let k = 0; k < 120; k++) {
        const f0 = 60 * (1300 / 60) ** (k / 119);
        expect(
          Math.abs(cents(hear(rate, voice(rate, f0, [0.3, 0.15, 0.075, 0.035], rnd)), f0)),
        ).toBeLessThan(5);
      }
      // The octave above is louder than the note itself.
      for (let k = 0; k < 40; k++) {
        const f0 = 80 * 10 ** (k / 39);
        const sound = voice(rate, f0, [0.03, 0.3, 0.2, 0.1, 0.05], rnd, 0.005);
        expect(Math.abs(cents(hear(rate, sound), f0))).toBeLessThan(5);
      }
    });
  }

  test(`${file}: a noisy voice with vibrato, and silence`, () => {
    const rnd = random(11);
    const amps = Array.from({ length: 10 }, (_, h) => 0.25 / (h + 1) ** 1.2);
    for (let k = 0; k < 60; k++) {
      const f0 = 80 * 12.5 ** (k / 59);
      expect(
        Math.abs(cents(hear(48_000, voice(48_000, f0, amps, rnd, 0.06, 40)), f0)),
      ).toBeLessThan(80);
    }
    for (const level of [0, 0.002]) {
      const quiet = Float32Array.from({ length: LENGTH }, () => 0.05 + level * (rnd() - 0.5));
      expect(hear(48_000, quiet) || 0).toBe(0);
    }
  });
}
