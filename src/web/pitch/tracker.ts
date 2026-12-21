import type { PitchSample } from "../../shared/baml.js";
import type {
  AccompanimentReference,
  PitchFrame,
  PitchTracker,
  PitchTrackerConfig,
} from "../../shared/player-contracts.js";
import { loadKernel } from "./load-kernel.js";
import { PitchFrameProcessor, type YinDetectionResult, YinDetector } from "./yin.js";

const WORKLET_PROCESSOR_NAME = "choir-dio-yin";
const DEFAULT_SAMPLE_RECORD_INTERVAL_SEC = 0.02; // ~50 Hz quantized BAML sample stream
const MAX_RECORDED_SAMPLES = 20_000;
const DEFAULT_RMS_GATE = 0.004;

export interface WorkletReading {
  hz: number | null;
  confidence: number;
  rms: number;
  timestampSec: number;
}

export interface PitchTrackerDiagnostics {
  active: boolean;
  contextState: AudioContextState | "none";
  sampleRate: number;
  deviceId: string | null;
  deviceLabel: string | null;
  trackMuted: boolean | null;
  trackReadyState: MediaStreamTrackState | null;
  usingAnalyserFallback: boolean;
  workletFramesReceived: number;
  usingSimd: boolean;
  framesReceived: number;
  maxPeak: number;
  latestRms: number;
  latestHz: number | null;
}

export interface PitchTrackerStartOptions {
  allowSuspended?: boolean;
  deviceId?: string | null;
  /** Internal: watchdog forcing a fresh capture stream. */
  retry?: boolean;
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
  private readonly silentListeners = new Set<
    (silent: boolean, deviceLabel: string | null) => void
  >();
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
  /** Called before smoothing, attribution, recording and display. Return false for obsolete audio. */
  resolveTarget?: (center: number, captureNow: number) => boolean;
  private priorFrameCount = 0;

  private audioContext: AudioContext | null = null;
  private ownsAudioContext = false;
  private micStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private silentSink: GainNode | null = null;
  private analyserNode: AnalyserNode | null = null;
  private analyserBuf: Float32Array<ArrayBuffer> | null = null;
  private fallbackDetector: YinDetector | null = null;
  private readonly fallbackResult: YinDetectionResult = { hz: null, confidence: 0, rms: 0 };
  private fallbackTimer: ReturnType<typeof setInterval> | null = null;
  private watchdogTimer: ReturnType<typeof setInterval> | null = null;
  private usingAnalyserFallback = false;
  private triedRawFallback = false;
  private selectedDeviceId: string | null = null;
  private activeDeviceId: string | null = null;
  private activeDeviceLabel: string | null = null;
  private runningElapsedMs = 0;
  private usingSimd = false;
  private workletFramesReceived = 0;
  private totalFramesReceived = 0;
  private maxObservedPeak = 0;
  private latestRms = 0;
  private latestHz: number | null = null;
  private silentNotified = false;
  private lastLoopbackStream: MediaStream | null = null;
  private startGen = 0;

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

  get usesDedicatedContext(): boolean {
    return this.ownsAudioContext;
  }

  get usingLoopbackAec(): boolean {
    return this._usingLoopbackAec;
  }

  get bleedHintRecommended(): boolean {
    return this.processor.bleedHintRecommended;
  }

  getActiveDeviceInfo(): { deviceId: string | null; label: string | null } {
    return { deviceId: this.activeDeviceId, label: this.activeDeviceLabel };
  }

  getDiagnostics(): PitchTrackerDiagnostics {
    const activeTrack = this.micStream?.getAudioTracks?.()[0];
    return {
      active: this._isActive,
      contextState: this.audioContext?.state ?? "none",
      sampleRate: this.audioContext?.sampleRate ?? 0,
      deviceId: this.activeDeviceId,
      deviceLabel: this.activeDeviceLabel,
      trackMuted: activeTrack ? Boolean(activeTrack.muted) : null,
      trackReadyState: activeTrack?.readyState ?? null,
      usingAnalyserFallback: this.usingAnalyserFallback,
      workletFramesReceived: this.workletFramesReceived,
      usingSimd: this.usingSimd && !this.usingAnalyserFallback,
      framesReceived: this.totalFramesReceived,
      maxPeak: this.maxObservedPeak,
      latestRms: this.latestRms,
      latestHz: this.latestHz,
    };
  }

  onSilentInputChange(listener: (silent: boolean, deviceLabel: string | null) => void): () => void {
    this.silentListeners.add(listener);
    return () => {
      this.silentListeners.delete(listener);
    };
  }

  private emitSilentInput(silent: boolean): void {
    if (this.silentNotified === silent) return;
    this.silentNotified = silent;
    for (const listener of this.silentListeners) {
      listener(silent, this.activeDeviceLabel);
    }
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
    options?: PitchTrackerStartOptions,
  ): Promise<void> {
    const requestedDeviceId =
      options?.deviceId !== undefined ? options.deviceId : this.selectedDeviceId;
    const deviceChanged = requestedDeviceId !== this.selectedDeviceId;

    if (this._isActive && !deviceChanged && !options?.retry) {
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

    if (this._isActive) {
      await this.stop();
    }

    const myGen = ++this.startGen;
    this.selectedDeviceId = requestedDeviceId ?? null;
    this.lastLoopbackStream = loopbackStream ?? null;
    if (!options?.retry) {
      this.triedRawFallback = false;
    }

    const requestMic =
      this.deps.getUserMedia ??
      ((constraints) => {
        if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
          throw new Error("Microphone capture (getUserMedia) is unavailable in this browser");
        }
        return navigator.mediaDevices.getUserMedia(constraints);
      });

    const deviceConstraint = this.selectedDeviceId
      ? { deviceId: { exact: this.selectedDeviceId } }
      : {};
    // Raw music capture prevents iOS/Android VoIP/VoiceProcessingIO from ducking speaker
    // accompaniment volume whenever the singer sings or speaks.
    // Never enable echoCancellation/AGC: voice processing ducks playback whenever the singer sings.
    const rawConstraints: MediaTrackConstraints = {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    };
    const audioConstraints: MediaTrackConstraints = { ...rawConstraints, ...deviceConstraint };

    let stream: MediaStream;
    try {
      stream = await requestMic({ audio: audioConstraints });
    } catch (err) {
      const errName = err instanceof Error ? err.name : "";
      if (errName === "OverconstrainedError" || errName === "ConstraintNotSatisfiedError") {
        stream = await requestMic({ audio: rawConstraints });
      } else {
        throw err;
      }
    }

    // Abort cleanly if stop() or a newer start() superseded this request while awaiting getUserMedia.
    if (myGen !== this.startGen) {
      for (const track of stream.getTracks()) {
        track.stop();
      }
      return;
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
        const resumePromise = targetCtx.resume().catch(() => undefined);
        if (!options?.allowSuspended) {
          // Bound the wait so Safari/WebKit never deadlocks start() if the getUserMedia prompt
          // expired the user-gesture window; the pointer/play wake handler finishes unlocking it.
          await Promise.race([
            resumePromise,
            new Promise<void>((resolve) => setTimeout(resolve, 180)),
          ]);
        }
      }

      const windowSamples = this.config.windowSamples ?? 2048;
      const rmsGate = this.config.rmsGate ?? DEFAULT_RMS_GATE;
      const yinThreshold = this.config.yinThreshold ?? 0.15;
      const confidenceGate = this.config.confidenceGate ?? 0.5;

      let workletNode: AudioWorkletNode | null = null;
      let silentSink: GainNode | null = null;
      let analyserNode: AnalyserNode | null = null;

      if (typeof targetCtx.createAnalyser === "function") {
        analyserNode = targetCtx.createAnalyser();
        analyserNode.fftSize = windowSamples;
        analyserNode.smoothingTimeConstant = 0;
        micSource.connect(analyserNode);
      }

      if (targetCtx.audioWorklet) {
        try {
          const pendingKernel = this.config.backend === "typescript" ? undefined : loadKernel();
          if (!loadedWorkletContexts.has(targetCtx)) {
            const workletUrl =
              this.config.workletUrl ??
              (await (this.deps.resolveWorkletUrl ?? defaultResolveWorkletUrl)());
            await targetCtx.audioWorklet.addModule(workletUrl);
            loadedWorkletContexts.add(targetCtx);
          }
          const kernel = await pendingKernel;

          if (myGen !== this.startGen) {
            if (dedicatedCtx) {
              try {
                await dedicatedCtx.close();
              } catch {
                // Ignore close errors.
              }
            }
            for (const track of stream.getTracks()) {
              track.stop();
            }
            return;
          }

          const createNode =
            this.deps.createWorkletNode ??
            ((ctx, name, opts) => new AudioWorkletNode(ctx, name, opts));

          const nodeOptions = {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            outputChannelCount: [1],
            processorOptions: {
              kernel,
              windowSamples,
              hopSize: 256,
              yinThreshold,
              rmsGate,
              confidenceGate,
            },
          };
          try {
            workletNode = createNode(targetCtx, WORKLET_PROCESSOR_NAME, nodeOptions);
          } catch (error) {
            if (!kernel) throw error;
            nodeOptions.processorOptions.kernel = undefined;
            workletNode = createNode(targetCtx, WORKLET_PROCESSOR_NAME, nodeOptions);
          }
          workletNode.onprocessorerror = () => {
            if (this.workletNode === workletNode) this.startAnalyserFallback();
          };
          silentSink = targetCtx.createGain();
          silentSink.gain.setValueAtTime(0, targetCtx.currentTime);

          // Connect through a zero-gain sink so Web Audio's pull graph drives process() silently.
          micSource.connect(workletNode);
          workletNode.connect(silentSink);
          silentSink.connect(targetCtx.destination);

          workletNode.port.onmessage = (
            event: MessageEvent<WorkletReading | Float64Array | "simd">,
          ) => {
            const data = event.data;
            if (!this._isActive || !data || this.workletNode !== workletNode) return;
            if (data === "simd") {
              this.usingSimd = true;
              return;
            }
            if (this.usingAnalyserFallback) {
              this.stopAnalyserFallback();
            }
            if (!(data instanceof Float64Array)) {
              this.workletFramesReceived++;
              this.ingestWorkletReading(data);
              return;
            }
            // Batched readings [hz|NaN, confidence, rms, timestampSec] * n (see yin-worklet.ts).
            for (let i = 0; i + 3 < data.length; i += 4) {
              if (!this._isActive) return;
              this.workletFramesReceived++;
              const hz = data[i] as number;
              this.ingestWorkletReading({
                hz: Number.isNaN(hz) ? null : hz,
                confidence: data[i + 1] as number,
                rms: data[i + 2] as number,
                timestampSec: data[i + 3] as number,
              });
            }
          };
        } catch (workletErr) {
          if (myGen !== this.startGen || !analyserNode) {
            throw workletErr;
          }
          workletNode = null;
        }
      } else if (!analyserNode) {
        throw new Error(
          "AudioWorklet is unavailable on this AudioContext (requires secure HTTPS context)",
        );
      }

      if (!workletNode && analyserNode && !silentSink) {
        silentSink = targetCtx.createGain();
        silentSink.gain.setValueAtTime(0, targetCtx.currentTime);
        analyserNode.connect(silentSink);
        silentSink.connect(targetCtx.destination);
      }

      const activeTrack = stream.getAudioTracks?.()[0];
      const trackSettings = activeTrack?.getSettings?.();
      this.activeDeviceId = trackSettings?.deviceId ?? this.selectedDeviceId;
      this.activeDeviceLabel = activeTrack?.label || null;
      this.audioContext = targetCtx;
      this.ownsAudioContext = dedicatedCtx !== null;
      this.micStream = stream;
      this.micSource = micSource;
      this.workletNode = workletNode;
      this.silentSink = silentSink;
      this.analyserNode = analyserNode;
      this.analyserBuf = analyserNode ? new Float32Array(new ArrayBuffer(windowSamples * 4)) : null;
      this.fallbackDetector = analyserNode
        ? new YinDetector({
            windowSamples,
            yinThreshold,
            rmsGate,
            confidenceGate,
          })
        : null;
      this.runningElapsedMs = 0;
      this.processor.reset();
      this.lastRecordedSec = -1;
      this.priorFrameCount = 0;
      this.usingSimd = false;
      this.workletFramesReceived = 0;
      this.totalFramesReceived = 0;
      this.maxObservedPeak = 0;
      this.latestRms = 0;
      this.latestHz = null;
      this.usingAnalyserFallback = false;
      this._isActive = true;
      this._usingLoopbackAec = Boolean(
        loopbackStream && (loopbackStream.getAudioTracks?.().length ?? 0) > 0,
      );
      this.emitSilentInput(false);

      if (!workletNode && analyserNode) {
        this.startAnalyserFallback();
      }
      if (analyserNode && !this.deps.createWorkletNode) {
        this.startCaptureWatchdog(audioContext);
      }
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

  private startAnalyserFallback(): void {
    if (
      this.fallbackTimer !== null ||
      !this.analyserNode ||
      !this.analyserBuf ||
      !this.fallbackDetector
    ) {
      return;
    }
    this.usingAnalyserFallback = true;
    const analyser = this.analyserNode;
    const buf = this.analyserBuf;
    const detector = this.fallbackDetector;
    this.fallbackTimer = setInterval(() => {
      if (!this._isActive || !this.audioContext || this.audioContext.state !== "running") return;
      analyser.getFloatTimeDomainData(buf);
      const sr = this.audioContext.sampleRate > 0 ? this.audioContext.sampleRate : 48_000;
      const res = detector.detectInto(buf, sr, this.fallbackResult);
      this.ingestWorkletReading({
        hz: res.hz,
        confidence: res.confidence,
        rms: res.rms,
        timestampSec: this.audioContext.currentTime - buf.length / (2 * sr),
      });
    }, 20);
  }

  private stopAnalyserFallback(): void {
    if (this.fallbackTimer !== null) {
      clearInterval(this.fallbackTimer);
      this.fallbackTimer = null;
    }
    this.usingAnalyserFallback = false;
  }

  private startCaptureWatchdog(primaryCtx: AudioContext): void {
    this.stopCaptureWatchdog();
    this.watchdogTimer = setInterval(() => {
      if (!this._isActive || !this.audioContext) return;
      if (this.audioContext.state !== "running") return;
      this.runningElapsedMs += 500;

      // Sample AnalyserNode peak directly so we can distinguish worklet stalls from silent streams.
      if (this.analyserNode && this.analyserBuf) {
        this.analyserNode.getFloatTimeDomainData(this.analyserBuf);
        let peak = 0;
        for (let i = 0; i < this.analyserBuf.length; i += 4) {
          const abs = Math.abs(this.analyserBuf[i] ?? 0);
          if (abs > peak) peak = abs;
        }
        if (peak > this.maxObservedPeak) {
          this.maxObservedPeak = peak;
        }
      }

      if (this.maxObservedPeak > 1e-6) {
        this.emitSilentInput(false);
      }

      // 1. If AudioWorklet delivered 0 messages after 1.0s of running context, engage AnalyserNode fallback.
      if (
        this.runningElapsedMs >= 1000 &&
        this.workletFramesReceived === this.priorFrameCount &&
        !this.usingAnalyserFallback &&
        this.analyserNode
      ) {
        this.startAnalyserFallback();
      }

      this.priorFrameCount = this.workletFramesReceived;

      // 2. macOS/Safari audio routes can occasionally zero-clamp either processed AEC or raw mic
      // capture when paired with Web Audio playback. Automatically retry once with the alternate mode.
      if (this.runningElapsedMs >= 1500 && this.maxObservedPeak <= 1e-6 && !this.triedRawFallback) {
        this.triedRawFallback = true;
        this.stopCaptureWatchdog();
        // Retry once with a fresh (still raw) stream.
        void this.start(primaryCtx, this.lastLoopbackStream, {
          allowSuspended: true,
          deviceId: this.selectedDeviceId,
          retry: true,
        }).catch(() => undefined);
        return;
      }

      // 3. If still receiving literally all-zero buffers after alternate mode retry, notify UI so
      // user can pick another microphone or check OS microphone privacy settings.
      if (this.runningElapsedMs >= 2500 && this.maxObservedPeak <= 1e-6 && this.triedRawFallback) {
        this.emitSilentInput(true);
      }
    }, 500);
  }

  private stopCaptureWatchdog(): void {
    if (this.watchdogTimer !== null) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
  }

  async stop(): Promise<void> {
    this.startGen++;
    this._isActive = false;
    this._usingLoopbackAec = false;
    this.stopCaptureWatchdog();
    this.stopAnalyserFallback();
    this.emitSilentInput(false);

    if (this.workletNode) {
      try {
        this.workletNode.onprocessorerror = null;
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

    if (this.analyserNode) {
      try {
        this.analyserNode.disconnect();
      } catch {
        // Ignore already disconnected analyser.
      }
      this.analyserNode = null;
    }
    this.analyserBuf = null;
    this.fallbackDetector = null;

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
    this.silentListeners.clear();
    this.clearSamples();
  }

  /** Evaluates a single worklet detection result against the active target and notifies listeners. */
  ingestWorkletReading(reading: WorkletReading): PitchFrame {
    this.totalFramesReceived++;
    this.latestRms = Number.isFinite(reading.rms) ? reading.rms : 0;
    this.latestHz = reading.hz;
    if (this.latestRms > this.maxObservedPeak) {
      this.maxObservedPeak = this.latestRms;
    }
    if (this.latestRms > 1e-6) {
      this.emitSilentInput(false);
    }

    const valid =
      this.resolveTarget?.(
        reading.timestampSec,
        this.audioContext?.currentTime ?? reading.timestampSec,
      ) ?? true;
    if (!valid) this.processor.reset();
    const frame = this.processor.processFields(
      valid ? reading.hz : null,
      reading.confidence,
      reading.rms,
      reading.timestampSec,
      this.currentBeat,
      this.currentRef,
      this._usingLoopbackAec,
    );

    if (!valid) return frame;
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
      ms_since_note_onset: frame.isOnsetGrace ? 0 : roundTo(this.currentRef.msSinceNoteOnset, 10),
      is_bleed_uncertain: frame.isBleedUncertain,
    });
  }
}
