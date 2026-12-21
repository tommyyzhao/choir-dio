import { YinDetector } from "../../src/web/pitch/yin";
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
