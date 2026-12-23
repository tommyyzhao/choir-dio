import { YinDetector } from "../../test/reference/pitch/yin";
import { distribution } from "./metrics";

// Time batches to reduce timer quantization on non-isolated browser pages.
// Construct windows once, outside timing. No network, audio graph or Canvas work.
export function kernel(rate: number) {
  const detector = new YinDetector();
  const output = { hz: null as number | null, confidence: 0, rms: 0 };
  const frames = Array.from({ length: 128 }, (_, index) => {
    const hz = [82.41, 130.81, 196, 220, 261.63, 349.23, 440, 659.25][index % 8] as number;
    return Float32Array.from({ length: 2048 }, (_, j) => {
      const phase = (2 * Math.PI * hz * (j + 256 * index)) / rate;
      return 0.085 * (Math.sin(phase) + 0.47 * Math.sin(phase * 2) + 0.23 * Math.sin(phase * 3));
    });
  });
  let checksum = 0;
  const durations: number[] = [];
  for (let i = 0; i < 36; i++) {
    const start = performance.now();
    for (const frame of frames) {
      detector.detectInto(frame, rate, output);
      checksum += output.hz ?? 0;
    }
    if (i >= 6) durations.push(performance.now() - start);
  }
  if (!Number.isFinite(checksum) || !checksum) throw Error("Invalid kernel result");
  return { windowsPerBatch: frames.length, batchMs: distribution(durations), checksum };
}

import { loadKernel } from "../../test/reference/pitch/load-kernel";
import { YinWorkletProcessor } from "../../test/reference/pitch/yin-worklet";

// Compare the same block adapter including incoming copies, ring and dispatch.
// Synchronous port stand-in. No browser scheduling or microphone in the timer.
export async function streaming(rate: number) {
  const module = await loadKernel();
  if (!module) throw Error("SIMD module unavailable");
  const clock = globalThis as typeof globalThis & { sampleRate?: number };
  clock.sampleRate = rate;
  const frames = Array.from({ length: 8192 }, (_, i) => {
    const hz = [110, 196, 261.63, 440][(i >> 7) % 4] as number;
    return [
      [
        Float32Array.from({ length: 128 }, (_, j) => {
          const phase = (2 * Math.PI * (i * 128 + j) * hz) / rate;
          return 0.085 * (Math.sin(phase) + 0.45 * Math.sin(2 * phase));
        }),
      ],
    ];
  });
  // Extend each batch well beyond WebKit’s millisecond timer quantization.
  const repeats = 3;
  const variants = [undefined, module].map((kernel) => {
    const node = new YinWorkletProcessor({ processorOptions: { kernel, hopSize: 256 } });
    if (node.usingSimd !== Boolean(kernel)) throw Error("Unexpected detector backend");
    let checksum = 0;
    node.port.postMessage = (batch: Float64Array) => {
      checksum += (batch[0] || 0) + (batch[4] || 0);
    };
    const ms: number[] = [];
    return {
      ms,
      run(warm: boolean) {
        const t = performance.now();
        for (let n = 0; n < repeats; n++) for (const inputs of frames) node.process(inputs, [], {});
        if (!warm) ms.push(performance.now() - t);
      },
      checksum: () => checksum,
    };
  });
  for (let i = 0; i < 12; i++) {
    variants.reverse();
    for (const v of variants) v.run(i < 3);
  }
  delete clock.sampleRate;
  const [ts, simd] = variants;
  if (!ts || !simd?.checksum() || Math.abs(ts.checksum() - simd.checksum()) > ts.checksum() * 1e-5)
    throw Error("Streaming disagreement");
  const a = distribution(ts.ms),
    b = distribution(simd.ms);
  return {
    blocks: frames.length * repeats,
    typescript: a,
    simd: b,
    speedup: b.p50 && a.p50 ? a.p50 / b.p50 : null,
  };
}
