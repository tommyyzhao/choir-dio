import { instantiateKernel } from "./kernel.js";
import { type YinDetectionResult, YinDetector } from "./yin.js";

export const YIN_WORKLET_PROCESSOR_NAME = "choir-dio-yin";

interface WorkletProcessorOptions {
  processorOptions?: {
    kernel?: WebAssembly.Module;
    windowSamples?: number;
    hopSize?: number;
    yinThreshold?: number;
    rmsGate?: number;
    confidenceGate?: number;
  };
}

interface WorkletGlobalConstructor {
  new (
    options?: WorkletProcessorOptions,
  ): {
    readonly port: MessagePort;
    process(
      inputs: Float32Array[][],
      outputs: Float32Array[][],
      parameters: Record<string, Float32Array>,
    ): boolean;
  };
}

declare const AudioWorkletProcessor: WorkletGlobalConstructor | undefined;
declare function registerProcessor(name: string, ctor: WorkletGlobalConstructor): void;
declare const sampleRate: number | undefined;
declare const currentFrame: number | undefined;
declare const currentTime: number | undefined;

const BaseAudioWorkletProcessor: WorkletGlobalConstructor =
  typeof AudioWorkletProcessor !== "undefined"
    ? AudioWorkletProcessor
    : class {
        readonly port = {
          postMessage() {},
          onmessage: null,
        } as unknown as MessagePort;

        process(): boolean {
          return true;
        }
      };

/** Hops per message: readings are posted in pairs to halve main-thread message tasks (~188 -> 94/s at 48 kHz). */
export const WORKLET_BATCH_HOPS = 2;
/** Floats per reading in a posted batch: hz (NaN = none), confidence, rms, timestampSec. */
export const WORKLET_READING_STRIDE = 4;

export interface WorkletPitchMessage {
  hz: number | null;
  confidence: number;
  rms: number;
  timestampSec: number;
}

export class YinWorkletProcessor extends BaseAudioWorkletProcessor {
  private readonly kernel: ReturnType<typeof instantiateKernel>;
  private partial = 0;
  private readonly windowSamples: number;
  private readonly hopSize: number;
  private readonly ringBuffer: Float32Array;
  private readonly analysisBuffer: Float32Array;
  private readonly detector: YinDetector;
  private readonly scratchResult: YinDetectionResult = { hz: null, confidence: 0, rms: 0 };
  // Each reading keeps its own audio timestamp, so batching adds no scoring/latency misalignment.
  private readonly batch = new Float64Array(WORKLET_BATCH_HOPS * WORKLET_READING_STRIDE);
  private batchCount = 0;

  private writeIndex = 0;
  private totalWritten = 0;
  private samplesSinceHop = 0;
  private running = true;

  constructor(options?: WorkletProcessorOptions) {
    super(options);
    const opts = options?.processorOptions;
    this.windowSamples = Math.max(256, opts?.windowSamples ?? 2048);
    this.hopSize = Math.max(128, opts?.hopSize ?? 512);
    this.kernel =
      this.windowSamples === 2048 &&
      this.hopSize === 256 &&
      (opts?.yinThreshold ?? 0.15) === 0.15 &&
      (opts?.rmsGate ?? 0.004) === 0.004 &&
      (opts?.confidenceGate ?? 0.5) === 0.5
        ? instantiateKernel(opts?.kernel, typeof sampleRate === "number" ? sampleRate : 48000)
        : null;
    if (this.kernel) this.port.postMessage("simd");
    this.ringBuffer = new Float32Array(this.windowSamples);
    this.analysisBuffer = new Float32Array(this.windowSamples);
    this.detector = new YinDetector({
      windowSamples: this.windowSamples,
      yinThreshold: opts?.yinThreshold,
      rmsGate: opts?.rmsGate,
      confidenceGate: opts?.confidenceGate,
    });

    this.port.onmessage = (event: MessageEvent<{ type?: string }>) => {
      if (event.data?.type === "stop") {
        this.running = false;
      }
    };
  }

  get usingSimd() {
    return this.kernel !== null;
  }

  override process(
    inputs: Float32Array[][],
    _outputs: Float32Array[][],
    _parameters: Record<string, Float32Array>,
  ): boolean {
    if (!this.running) return false;

    const inputChannels = inputs[0];
    if (!inputChannels || inputChannels.length === 0) {
      return true;
    }

    // Pick the active channel with the strongest signal (supports mono mics AND 2-channel USB
    // interfaces where the vocal mic is plugged into Input 2).
    let channel = inputChannels[0];
    if (inputChannels.length > 1) {
      let bestEnergy = -1;
      for (let c = 0; c < inputChannels.length; c++) {
        const cand = inputChannels[c];
        if (!cand || cand.length === 0) continue;
        let energy = 0;
        for (let i = 0; i < cand.length; i += 4) {
          const v = cand[i] ?? 0;
          if (Number.isFinite(v)) energy += v * v;
        }
        if (energy > bestEnergy) {
          bestEnergy = energy;
          channel = cand;
        }
      }
    }
    if (!channel || channel.length === 0) {
      return true;
    }

    const sr = typeof sampleRate === "number" ? sampleRate : 48000;
    const start =
      typeof currentFrame === "number"
        ? currentFrame
        : typeof currentTime === "number"
          ? Math.round(currentTime * sr)
          : this.totalWritten;
    const kernel = this.kernel;
    // The browser need not supply exactly 128 samples. Preserve partial blocks
    // and give each completed hop its own source time, even in a long callback.
    let offset = 0;
    while (offset < channel.length) {
      if (kernel) {
        if (offset === 0 && this.partial === 0 && channel.length === 128) {
          kernel.input.set(channel);
          offset = 128;
        } else {
          while (this.partial < 128 && offset < channel.length)
            kernel.input[this.partial++] = channel[offset++] as number;
          if (this.partial < 128) break;
          this.partial = 0;
        }
        if (kernel.push())
          this.emit(
            kernel.out[0] || null,
            kernel.out[1] as number,
            kernel.out[2] as number,
            // Half a window, and the 32 samples the echo filter needs.
            (start + offset - 1056) / sr,
          );
      } else {
        const win = this.windowSamples;
        const sample = channel[offset++] as number;
        this.ringBuffer[this.writeIndex] = Number.isFinite(sample) ? sample : 0;
        if (++this.writeIndex === win) this.writeIndex = 0;
        this.samplesSinceHop++;
        if (this.totalWritten + offset < win || this.samplesSinceHop < this.hopSize) continue;
        this.samplesSinceHop %= this.hopSize;
        let read = this.writeIndex;
        for (let i = 0; i < win; i++) {
          this.analysisBuffer[i] = this.ringBuffer[read] as number;
          if (++read === win) read = 0;
        }
        const r = this.detector.detectInto(this.analysisBuffer, sr, this.scratchResult);
        this.emit(r.hz, r.confidence, r.rms, (start + offset - win / 2) / sr);
      }
    }
    this.totalWritten += channel.length;
    return true;
  }

  private emit(hz: number | null, confidence: number, rms: number, center: number) {
    const o = this.batchCount * WORKLET_READING_STRIDE;
    this.batch[o] = hz ?? Number.NaN;
    this.batch[o + 1] = confidence;
    this.batch[o + 2] = rms;
    this.batch[o + 3] = center;
    if (++this.batchCount === WORKLET_BATCH_HOPS) {
      this.batchCount = 0;
      this.port.postMessage(this.batch);
    }
  }
}

if (typeof registerProcessor === "function") {
  registerProcessor(YIN_WORKLET_PROCESSOR_NAME, YinWorkletProcessor);
}
