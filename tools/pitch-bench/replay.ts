import { readFileSync } from "node:fs";
import type { PitchFrame } from "../../src/shared/player-contracts";
import { PitchFrameProcessor } from "../../test/reference/pitch/yin";
import {
  WORKLET_BATCH_HOPS,
  WORKLET_READING_STRIDE,
  YinWorkletProcessor,
} from "../../test/reference/pitch/yin-worklet";
import type { StripElementLike } from "../../test/reference/stage/renderer";
import { distribution } from "./metrics";
import { stage } from "./stage";

const kernel =
  process.env.PITCH_BACKEND === "typescript"
    ? undefined
    : new WebAssembly.Module(new Uint8Array(readFileSync("src/web/pitch/yin.wasm")));
const ref = {
  myPartMidi: null,
  activeMidis: [],
  phraseIndex: null,
  accompanimentGain: 0,
  msSinceNoteOnset: 0,
};
const windowSamples = 2048,
  hopSize = 256,
  quantum = 128;
export type Reading = {
  center: number;
  delivered: number;
  raw: number | null;
  frame: PitchFrame;
  last: boolean;
};

// In a standalone CLI process keep the simulated clock properties defined
// across clips. Repeated deletion can invalidate JavaScriptCore optimizations.
export function initializeReplayClock() {
  Object.assign(globalThis, { sampleRate: 0, currentTime: 0 });
}

// This is the production worklet with a synchronous message port. Only time process(),
// copying the posted batch before reuse. Gating and rendering run outside that timer.
export function replay(
  pcm: Float32Array,
  sr: number,
  receive: (r: Reading) => void,
  timed = false,
) {
  const clock = globalThis as typeof globalThis & { sampleRate?: number; currentTime?: number };
  const oldRate = clock.sampleRate,
    oldTime = clock.currentTime;
  const gate = new PitchFrameProcessor();
  clock.sampleRate = sr;
  const worklet = new YinWorkletProcessor({ processorOptions: { windowSamples, hopSize, kernel } });
  const buffer = new Float64Array(WORKLET_BATCH_HOPS * WORKLET_READING_STRIDE);
  let ready = false;
  worklet.port.postMessage = (batch: Float64Array) => {
    buffer.set(batch);
    ready = true;
  };
  const times: number[] = [];
  try {
    clock.sampleRate = sr;
    for (let i = 0; i + quantum <= pcm.length; i += quantum) {
      clock.currentTime = i / sr;
      const inputs = [[pcm.subarray(i, i + quantum)]];
      const t = timed ? performance.now() : 0;
      worklet.process(inputs, [], {});
      if (timed && i >= sr) times.push(performance.now() - t);
      if (!ready) continue;
      ready = false;
      for (let j = 0; j < buffer.length; j += WORKLET_READING_STRIDE) {
        const raw = buffer[j] || null,
          stamp = buffer[j + 3] as number;
        const frame = gate.processFields(
          raw,
          buffer[j + 1] as number,
          buffer[j + 2] as number,
          stamp,
          4.1,
          ref,
          false,
        );
        receive({
          center: stamp,
          delivered: (i + quantum) / sr,
          raw,
          frame,
          last: j + WORKLET_READING_STRIDE === buffer.length,
        });
      }
    }
  } finally {
    if (oldRate === undefined) delete clock.sampleRate;
    else clock.sampleRate = oldRate;
    if (oldTime === undefined) delete clock.currentTime;
    else clock.currentTime = oldTime;
  }
  return distribution(times);
}

function canvas(): StripElementLike {
  const ctx = new Proxy(
    { measureText: (t: string) => ({ width: t.length * 7 }) },
    { get: (t, k) => Reflect.get(t, k) ?? (() => {}) },
  );
  return {
    width: 390,
    height: 500,
    style: { width: "", transform: "" },
    getContext: () => ctx,
  } as unknown as StripElementLike;
}

export function visibility(pcm: Float32Array, sr: number) {
  const { renderer, draw } = stage(canvas);
  let any = 0,
    full = 0,
    bursts = 0,
    passed = 0,
    appearances = 0,
    frames = 0,
    prior = false,
    visible = false;
  function until(end: number) {
    while (frames / 60 < end) {
      const { alpha } = draw(1 + frames / 60, false, 4.1);
      if (alpha > 0) {
        if (!visible) appearances++;
        any++;
      }
      visible = alpha > 0;
      if (alpha === 1) full++;
      frames++;
    }
  }
  replay(pcm, sr, ({ frame, delivered }) => {
    until(delivered);
    if (frame.detectedHz) {
      passed++;
      if (!prior) bursts++;
    }
    prior = frame.detectedHz !== null;
    renderer.pushPitchFrame(frame, false, 1 + delivered);
  });
  until(pcm.length / sr);
  return { passed, bursts, appearances, anySec: any / 60, fullSec: full / 60, frames };
}

export function noiseSet(sr: number, seconds = 60) {
  let seed = 11;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed / 2147483647) * 2 - 1;
  };
  return (["rumble", "fan", "hum", "silence"] as const).map((kind) => {
    const pcm = new Float32Array(sr * seconds);
    let b = 0,
      sum = 0;
    for (let i = 0; i < pcm.length; i++) {
      const a = (2 * Math.PI * 60 * i) / sr;
      b = b * 0.995 + 0.1 * rand();
      const s =
        kind === "rumble"
          ? b
          : kind === "fan"
            ? b + 0.08 * Math.sin(a) + 0.05 * Math.sin(a * 2)
            : kind === "hum"
              ? Math.sin(a * 2)
              : 0;
      pcm[i] = s;
      sum += s * s;
    }
    const scale = sum ? 0.012 / Math.sqrt(sum / pcm.length) : 0;
    for (let i = 0; i < pcm.length; i++) pcm[i] = (pcm[i] as number) * scale;
    return { kind, pcm };
  });
}
