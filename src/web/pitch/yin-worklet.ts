import { type YinDetectionResult, YinDetector } from "./yin.js";

export const YIN_WORKLET_PROCESSOR_NAME = "choir-dio-yin";

interface WorkletProcessorOptions {
  processorOptions?: {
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

/** Hops per message: readings are posted in pairs to halve main-thread message tasks (~94 -> 47/s). */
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
          energy += v * v;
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

    const len = channel.length;
    const win = this.windowSamples;
    const ring = this.ringBuffer;

    for (let i = 0; i < len; i++) {
      ring[this.writeIndex] = channel[i] ?? 0;
      this.writeIndex++;
      if (this.writeIndex >= win) {
        this.writeIndex = 0;
      }
    }

    this.totalWritten += len;
    this.samplesSinceHop += len;

    if (this.totalWritten >= win && this.samplesSinceHop >= this.hopSize) {
      this.samplesSinceHop %= this.hopSize;

      // Copy ring buffer linearly into analysisBuffer with direct index loops (zero TypedArray views).
      const analysis = this.analysisBuffer;
      const writeIdx = this.writeIndex;
      const tailLen = win - writeIdx;
      for (let i = 0; i < tailLen; i++) {
        analysis[i] = ring[writeIdx + i] as number;
      }
      for (let i = 0; i < writeIdx; i++) {
        analysis[tailLen + i] = ring[i] as number;
      }

      const sr = typeof sampleRate === "number" && sampleRate > 0 ? sampleRate : 48_000;
      const nowSec =
        typeof currentTime === "number" ? currentTime : this.totalWritten / Math.max(1, sr);

      const res = this.detector.detectInto(analysis, sr, this.scratchResult);
      const o = this.batchCount * WORKLET_READING_STRIDE;
      this.batch[o] = res.hz ?? Number.NaN;
      this.batch[o + 1] = res.confidence;
      this.batch[o + 2] = res.rms;
      this.batch[o + 3] = nowSec;
      if (++this.batchCount === WORKLET_BATCH_HOPS) {
        this.batchCount = 0;
        this.port.postMessage(this.batch);
      }
    }

    return true;
  }
}

if (typeof registerProcessor === "function") {
  registerProcessor(YIN_WORKLET_PROCESSOR_NAME, YinWorkletProcessor);
}
