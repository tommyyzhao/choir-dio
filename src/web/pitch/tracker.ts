import type { PitchSample } from "../../shared/baml.js";
import type {
  AccompanimentReference,
  PitchFrame,
  PitchTracker,
  PitchTrackerConfig,
} from "../../shared/player-contracts.js";
import { PitchFrameProcessor } from "./yin.js";

const WORKLET_PROCESSOR_NAME = "choir-dio-yin";
const DEFAULT_SAMPLE_RECORD_INTERVAL_SEC = 0.02; // ~50 Hz quantized BAML sample stream
const MAX_RECORDED_SAMPLES = 20_000;

export interface WorkletReading {
  hz: number | null;
  confidence: number;
  rms: number;
  timestampSec: number;
}

export interface WorkletPitchTrackerDeps {
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  createWorkletNode?: (
    ctx: AudioContext,
    name: string,
    options?: AudioWorkletNodeOptions,
  ) => AudioWorkletNode;
  resolveWorkletUrl?: () => Promise<string>;
}

const loadedWorkletContexts = new WeakSet<AudioContext>();

async function defaultResolveWorkletUrl(): Promise<string> {
  if (typeof __CHOIR_DIO_WORKLET_URL__ === "string" && __CHOIR_DIO_WORKLET_URL__.length > 0) {
    return __CHOIR_DIO_WORKLET_URL__;
  }
  try {
    const mod = await import("./yin-worklet.ts?worker&url");
    if (typeof mod.default === "string" && mod.default.length > 0) {
      return mod.default;
    }
  } catch {
    // Fallback for plain ESM/Node/Bun environments without Vite worker bundler.
  }
  return new URL(/* @vite-ignore */ "./yin-worklet.ts", import.meta.url).href;
}

function roundTo(value: number, factor: number): number {
  return Math.round(value * factor) / factor;
}

export class WorkletPitchTracker implements PitchTracker {
  private readonly config: PitchTrackerConfig;
  private readonly deps: WorkletPitchTrackerDeps;
  private readonly processor: PitchFrameProcessor;
  private readonly listeners = new Set<(frame: PitchFrame) => void>();
  private readonly recordedSamples: PitchSample[] = [];

  private _isActive = false;
  private _usingLoopbackAec = false;
  private currentBeat = 0;
  private isPlaying = true;
  private currentRef: AccompanimentReference = {
    activeMidis: [],
    accompanimentGain: 0,
    myPartMidi: null,
    phraseIndex: null,
    msSinceNoteOnset: 0,
  };
  private lastRecordedSec = -1;

  private audioContext: AudioContext | null = null;
  private ownsAudioContext = false;
  private micStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private silentSink: GainNode | null = null;

  constructor(config?: PitchTrackerConfig, deps?: WorkletPitchTrackerDeps) {
    this.config = config ?? {};
    this.deps = deps ?? {};
    this.processor = new PitchFrameProcessor(this.config);
  }

  get isActive(): boolean {
    return this._isActive;
  }

  get isContextRunning(): boolean {
    return this._isActive && this.audioContext?.state === "running";
  }

  get usingLoopbackAec(): boolean {
    return this._usingLoopbackAec;
  }

  get bleedHintRecommended(): boolean {
    return this.processor.bleedHintRecommended;
  }

  async ensureContextRunning(): Promise<boolean> {
    if (!this.audioContext) return false;
    if (this.audioContext.state !== "running") {
      try {
        await this.audioContext.resume();
      } catch {
        return false;
      }
    }
    return this.audioContext.state === "running";
  }

  async start(
    audioContext: AudioContext,
    loopbackStream?: MediaStream | null,
    options?: { allowSuspended?: boolean },
  ): Promise<void> {
    if (this._isActive) {
      const targetCtx =
        this.ownsAudioContext && this.audioContext ? this.audioContext : audioContext;
      this.audioContext = targetCtx;
      if (targetCtx.state !== "running") {
        if (options?.allowSuspended) {
          void targetCtx.resume().catch(() => undefined);
        } else {
          await targetCtx.resume();
        }
      }
      this._usingLoopbackAec = Boolean(
        loopbackStream && (loopbackStream.getAudioTracks?.().length ?? 0) > 0,
      );
      return;
    }

    const requestMic =
      this.deps.getUserMedia ??
      ((constraints) => {
        if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
          throw new Error("Microphone capture (getUserMedia) is unavailable in this browser");
        }
        return navigator.mediaDevices.getUserMedia(constraints);
      });

    let stream: MediaStream;
    try {
      stream = await requestMic({
        audio: {
          echoCancellation: true,
          noiseSuppression: false,
          autoGainControl: true,
        },
      });
    } catch (err) {
      const errName = err instanceof Error ? err.name : "";
      if (errName === "OverconstrainedError" || errName === "ConstraintNotSatisfiedError") {
        stream = await requestMic({ audio: true });
      } else {
        throw err;
      }
    }

    let dedicatedCtx: AudioContext | null = null;
    try {
      let targetCtx = audioContext;
      let micSource: MediaStreamAudioSourceNode;
      try {
        micSource = targetCtx.createMediaStreamSource(stream);
      } catch (sourceErr) {
        // Firefox / macOS Bluetooth headsets can reject createMediaStreamSource when playback and
        // capture hardware sample rates differ; fall back to a dedicated capture AudioContext.
        const AudioCtx =
          globalThis.AudioContext ??
          (globalThis as unknown as { webkitAudioContext?: typeof AudioContext })
            .webkitAudioContext;
        if (!AudioCtx) {
          throw sourceErr;
        }
        const trackSampleRate = stream.getAudioTracks?.()[0]?.getSettings?.()?.sampleRate;
        dedicatedCtx =
          typeof trackSampleRate === "number" && trackSampleRate >= 8000
            ? new AudioCtx({ sampleRate: trackSampleRate })
            : new AudioCtx();
        targetCtx = dedicatedCtx;
        micSource = targetCtx.createMediaStreamSource(stream);
      }

      if (targetCtx.state !== "running") {
        if (options?.allowSuspended) {
          // Non-blocking resume: wakes immediately on Chrome/Firefox once mic permission is active
          // without hanging if browser autoplay still awaits a user gesture.
          void targetCtx.resume().catch(() => undefined);
        } else {
          await targetCtx.resume();
        }
      }

      if (!targetCtx.audioWorklet) {
        throw new Error(
          "AudioWorklet is unavailable on this AudioContext (requires secure HTTPS context)",
        );
      }

      if (!loadedWorkletContexts.has(targetCtx)) {
        const workletUrl =
          this.config.workletUrl ??
          (await (this.deps.resolveWorkletUrl ?? defaultResolveWorkletUrl)());
        await targetCtx.audioWorklet.addModule(workletUrl);
        loadedWorkletContexts.add(targetCtx);
      }

      const createNode =
        this.deps.createWorkletNode ?? ((ctx, name, opts) => new AudioWorkletNode(ctx, name, opts));

      const workletNode = createNode(targetCtx, WORKLET_PROCESSOR_NAME, {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
        processorOptions: {
          windowSamples: this.config.windowSamples ?? 2048,
          hopSize: 512,
          yinThreshold: this.config.yinThreshold ?? 0.15,
          rmsGate: this.config.rmsGate ?? 0.004,
          confidenceGate: this.config.confidenceGate ?? 0.5,
        },
      });

      const silentSink = targetCtx.createGain();
      silentSink.gain.setValueAtTime(0, targetCtx.currentTime);

      // Connect through a zero-gain sink so Web Audio's pull graph drives process() silently.
      micSource.connect(workletNode);
      workletNode.connect(silentSink);
      silentSink.connect(targetCtx.destination);

      workletNode.port.onmessage = (event: MessageEvent<WorkletReading>) => {
        if (!this._isActive || !event.data) return;
        this.ingestWorkletReading(event.data);
      };

      this.audioContext = targetCtx;
      this.ownsAudioContext = dedicatedCtx !== null;
      this.micStream = stream;
      this.micSource = micSource;
      this.workletNode = workletNode;
      this.silentSink = silentSink;
      this._isActive = true;
      this._usingLoopbackAec = Boolean(
        loopbackStream && (loopbackStream.getAudioTracks?.().length ?? 0) > 0,
      );
    } catch (error) {
      if (dedicatedCtx) {
        try {
          await dedicatedCtx.close();
        } catch {
          // Ignore close errors during rollback.
        }
      }
      for (const track of stream.getTracks()) {
        track.stop();
      }
      throw error;
    }
  }

  async stop(): Promise<void> {
    this._isActive = false;
    this._usingLoopbackAec = false;

    if (this.workletNode) {
      try {
        this.workletNode.port.onmessage = null;
        this.workletNode.port.postMessage({ type: "stop" });
      } catch {
        // Ignore closed worklet ports.
      }
      try {
        this.workletNode.disconnect();
      } catch {
        // Ignore already disconnected nodes.
      }
      this.workletNode = null;
    }

    if (this.micSource) {
      try {
        this.micSource.disconnect();
      } catch {
        // Ignore already disconnected source.
      }
      this.micSource = null;
    }

    if (this.silentSink) {
      try {
        this.silentSink.disconnect();
      } catch {
        // Ignore already disconnected sink.
      }
      this.silentSink = null;
    }

    const ctxToClose = this.ownsAudioContext ? this.audioContext : null;
    this.ownsAudioContext = false;
    this.audioContext = null;
    if (ctxToClose) {
      try {
        await ctxToClose.close();
      } catch {
        // Ignore already closed contexts.
      }
    }
    if (this.micStream) {
      for (const track of this.micStream.getTracks()) {
        track.stop();
      }
      this.micStream = null;
    }
  }

  updateTarget(beat: number, ref: AccompanimentReference, isPlaying = true): void {
    this.currentBeat = beat;
    this.currentRef = ref;
    this.isPlaying = isPlaying;
  }

  onFrame(listener: (frame: PitchFrame) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getRecordedSamples(): PitchSample[] {
    return this.recordedSamples.slice();
  }

  clearSamples(): void {
    this.recordedSamples.length = 0;
    this.lastRecordedSec = -1;
    this.processor.reset();
  }

  async dispose(): Promise<void> {
    await this.stop();
    this.listeners.clear();
    this.clearSamples();
  }

  /** Evaluates a single worklet detection result against the active target and notifies listeners. */
  ingestWorkletReading(reading: WorkletReading): PitchFrame {
    const frame = this.processor.processFields(
      reading.hz,
      reading.confidence,
      reading.rms,
      reading.timestampSec,
      this.currentBeat,
      this.currentRef,
      this._usingLoopbackAec,
    );

    this.maybeRecordSample(frame);
    for (const listener of this.listeners) {
      listener(frame);
    }
    return frame;
  }

  private maybeRecordSample(frame: PitchFrame): void {
    if (!this.isPlaying || frame.targetMidi === null || frame.phraseIndex === null) return;
    if (
      this.lastRecordedSec >= 0 &&
      frame.timestampSec - this.lastRecordedSec < DEFAULT_SAMPLE_RECORD_INTERVAL_SEC - 1e-6
    ) {
      return;
    }
    if (this.recordedSamples.length >= MAX_RECORDED_SAMPLES) {
      return;
    }
    this.lastRecordedSec = frame.timestampSec;
    this.recordedSamples.push({
      beat: roundTo(frame.beat, 1000),
      midi_target: frame.targetMidi,
      detected_hz: frame.detectedHz !== null ? roundTo(frame.detectedHz, 100) : null,
      confidence: roundTo(frame.confidence, 1000),
      phrase_index: frame.phraseIndex,
      ms_since_note_onset: roundTo(this.currentRef.msSinceNoteOnset, 10),
      is_bleed_uncertain: frame.isBleedUncertain,
    });
  }
}
