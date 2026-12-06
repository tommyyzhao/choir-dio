import {
  type AccompanimentReference,
  CHORAL_POCKET_CENTS,
  classifyPitchZone,
  DRIFT_CENTS,
  hzToMidiFloat,
  ONSET_GRACE_MS,
  octaveEquivalentCents,
  type PitchFrame,
  type PitchTrackerConfig,
} from "../../shared/player-contracts.js";

export interface YinDetectionResult {
  hz: number | null;
  confidence: number;
  rms: number;
}

export interface YinDetectorOptions {
  windowSamples?: number;
  yinThreshold?: number;
  rmsGate?: number;
  confidenceGate?: number;
  minHz?: number;
  maxHz?: number;
}

const DEFAULT_WINDOW_SAMPLES = 2048;
const DEFAULT_YIN_THRESHOLD = 0.15;
const DEFAULT_RMS_GATE = 0.004;
const DEFAULT_CONFIDENCE_GATE = 0.5;
const DEFAULT_MIN_HZ = 55;
const DEFAULT_MAX_HZ = 1400;
const SMOOTHER_CAPACITY = 16;

/**
 * Zero-GC YIN / pYIN pitch detector using pre-allocated CMNDF scratch buffers.
 */
export class YinDetector {
  readonly windowSamples: number;
  readonly yinThreshold: number;
  readonly rmsGate: number;
  readonly confidenceGate: number;
  readonly minHz: number;
  readonly maxHz: number;

  private readonly halfWindow: number;
  private readonly cmndf: Float32Array;

  constructor(options?: YinDetectorOptions) {
    this.windowSamples = Math.max(256, options?.windowSamples ?? DEFAULT_WINDOW_SAMPLES);
    this.yinThreshold = options?.yinThreshold ?? DEFAULT_YIN_THRESHOLD;
    this.rmsGate = options?.rmsGate ?? DEFAULT_RMS_GATE;
    this.confidenceGate = options?.confidenceGate ?? DEFAULT_CONFIDENCE_GATE;
    this.minHz = options?.minHz ?? DEFAULT_MIN_HZ;
    this.maxHz = options?.maxHz ?? DEFAULT_MAX_HZ;

    this.halfWindow = Math.floor(this.windowSamples / 2);
    this.cmndf = new Float32Array(this.halfWindow + 1);
  }

  detect(frame: Float32Array, sampleRate: number): YinDetectionResult {
    const out: YinDetectionResult = { hz: null, confidence: 0, rms: 0 };
    return this.detectInto(frame, sampleRate, out);
  }

  detectInto(frame: Float32Array, sampleRate: number, out: YinDetectionResult): YinDetectionResult {
    const n = Math.min(frame.length, this.windowSamples);
    const half = Math.floor(n / 2);
    if (half < 16 || sampleRate <= 0) {
      out.hz = null;
      out.confidence = 0;
      out.rms = 0;
      return out;
    }

    // Compute DC-removed RMS so phone mic bias never trips the energy gate.
    let mean = 0;
    for (let i = 0; i < n; i++) {
      mean += frame[i] as number;
    }
    mean /= n;

    let sumSq = 0;
    for (let i = 0; i < n; i++) {
      const d = (frame[i] as number) - mean;
      sumSq += d * d;
    }
    const rms = Math.sqrt(sumSq / n);
    out.rms = rms;

    if (rms < this.rmsGate) {
      out.hz = null;
      out.confidence = 0;
      return out;
    }

    const minLag = Math.max(2, Math.floor(sampleRate / this.maxHz));
    const maxLag = Math.min(half - 1, Math.ceil(sampleRate / this.minHz));
    if (maxLag <= minLag + 2) {
      out.hz = null;
      out.confidence = 0;
      return out;
    }

    const cmndf = this.cmndf;
    cmndf[0] = 1;

    let runningSum = 0;
    for (let tau = 1; tau <= maxLag; tau++) {
      let sqDiff = 0;
      // 2x sample stride halves AudioWorklet CPU cost while preserving <6¢ sub-sample YIN accuracy.
      for (let j = 0; j < half; j += 2) {
        const delta = (frame[j] as number) - (frame[j + tau] as number);
        sqDiff += delta * delta;
      }
      runningSum += sqDiff;
      cmndf[tau] = runningSum > 1e-12 ? (sqDiff * tau) / runningSum : 1;
    }

    // Step 1: First local minimum below YIN threshold resists octave-low jumps.
    let bestTau = -1;
    for (let tau = minLag; tau <= maxLag; tau++) {
      if ((cmndf[tau] ?? 1) < this.yinThreshold) {
        while (tau + 1 <= maxLag && (cmndf[tau + 1] ?? 1) < (cmndf[tau] ?? 1)) {
          tau++;
        }
        bestTau = tau;
        break;
      }
    }

    // Step 2: Soft global fallback with pYIN-style subharmonic check.
    if (bestTau === -1) {
      let minVal = Number.POSITIVE_INFINITY;
      for (let tau = minLag; tau <= maxLag; tau++) {
        const val = cmndf[tau] ?? 1;
        if (val < minVal) {
          minVal = val;
          bestTau = tau;
        }
      }
      if (bestTau > 0) {
        const halfCenter = Math.round(bestTau / 2);
        if (halfCenter >= minLag) {
          let halfBestTau = halfCenter;
          let halfMinVal = cmndf[halfCenter] ?? 1;
          for (
            let t = Math.max(minLag, halfCenter - 2);
            t <= Math.min(maxLag, halfCenter + 2);
            t++
          ) {
            const val = cmndf[t] ?? 1;
            if (val < halfMinVal) {
              halfMinVal = val;
              halfBestTau = t;
            }
          }
          if (halfMinVal < 0.42 && halfMinVal <= minVal + 0.12) {
            bestTau = halfBestTau;
          }
        }
      }
    }

    if (bestTau <= 0) {
      out.hz = null;
      out.confidence = 0;
      return out;
    }

    const cmndfVal = cmndf[bestTau] ?? 1;
    const confidence = Math.max(0, Math.min(1, 1 - cmndfVal));
    out.confidence = confidence;

    if (confidence < this.confidenceGate) {
      out.hz = null;
      return out;
    }

    // Parabolic interpolation around bestTau for sub-sample frequency precision.
    let refinedTau = bestTau;
    if (bestTau > minLag && bestTau < maxLag) {
      const s0 = cmndf[bestTau - 1] ?? cmndfVal;
      const s1 = cmndfVal;
      const s2 = cmndf[bestTau + 1] ?? cmndfVal;
      const denom = 2 * (s0 - 2 * s1 + s2);
      if (Math.abs(denom) > 1e-12) {
        const shift = Math.max(-0.5, Math.min(0.5, (s0 - s2) / denom));
        refinedTau = bestTau + shift;
      }
    }

    const hz = sampleRate / refinedTau;
    if (!Number.isFinite(hz) || hz < this.minHz || hz > this.maxHz) {
      out.hz = null;
      out.confidence = 0;
      return out;
    }

    out.hz = hz;
    return out;
  }
}

/**
 * Zero-GC step-aware vibrato-center median + EMA pitch smoother (~65ms default).
 * Smooths choral vibrato on steady holds while flushing old-note history immediately on pitch steps.
 */
export class VibratoCenterSmoother {
  private readonly smoothingSec: number;
  private readonly histTimes = new Float64Array(SMOOTHER_CAPACITY);
  private readonly histMidis = new Float64Array(SMOOTHER_CAPACITY);
  private readonly sortScratch = new Float64Array(SMOOTHER_CAPACITY);
  private count = 0;
  private writeIndex = 0;
  private emaMidi: number | null = null;
  private lastTimeSec = -1;
  private largeJumpStreak = 0;

  constructor(smoothingMs = 65) {
    this.smoothingSec = Math.max(0.015, smoothingMs / 1000);
  }

  reset(): void {
    this.count = 0;
    this.writeIndex = 0;
    this.emaMidi = null;
    this.lastTimeSec = -1;
    this.largeJumpStreak = 0;
  }

  push(hz: number | null, timestampSec: number): number | null {
    if (hz === null || hz <= 0 || !Number.isFinite(hz)) {
      if (this.lastTimeSec >= 0 && timestampSec - this.lastTimeSec > 0.14) {
        this.reset();
      }
      return null;
    }

    if (this.lastTimeSec >= 0 && timestampSec - this.lastTimeSec > 0.14) {
      this.reset();
    }

    const rawMidi = hzToMidiFloat(hz);
    const dtSec = this.lastTimeSec >= 0 ? Math.max(0.004, timestampSec - this.lastTimeSec) : 0.016;
    this.lastTimeSec = timestampSec;

    // On a genuine melodic step (> 0.85 semitones persisting for 2 hops), flush the old-note
    // median buffer and snap immediately so note transitions don't drag 65–90ms behind.
    if (this.emaMidi !== null && Math.abs(rawMidi - this.emaMidi) > 0.85) {
      this.largeJumpStreak++;
      if (this.largeJumpStreak >= 2) {
        this.histTimes[0] = timestampSec;
        this.histMidis[0] = rawMidi;
        this.count = 1;
        this.writeIndex = 1 % SMOOTHER_CAPACITY;
        this.emaMidi = rawMidi;
        this.largeJumpStreak = 0;
        return 440 * 2 ** ((this.emaMidi - 69) / 12);
      }
    } else {
      this.largeJumpStreak = 0;
    }

    this.histTimes[this.writeIndex] = timestampSec;
    this.histMidis[this.writeIndex] = rawMidi;
    this.writeIndex = (this.writeIndex + 1) % SMOOTHER_CAPACITY;
    if (this.count < SMOOTHER_CAPACITY) this.count++;

    // Collect samples inside the ~65ms vibrato window into pre-allocated scratch array.
    let activeCount = 0;
    const minTime = timestampSec - this.smoothingSec;
    for (let i = 0; i < this.count; i++) {
      if ((this.histTimes[i] ?? -1) >= minTime) {
        this.sortScratch[activeCount++] = this.histMidis[i] ?? rawMidi;
      }
    }

    let medianMidi = rawMidi;
    if (activeCount > 0) {
      // Insertion sort on <=16 elements (zero heap allocations).
      for (let i = 1; i < activeCount; i++) {
        const key = this.sortScratch[i] ?? 0;
        let j = i - 1;
        while (j >= 0 && (this.sortScratch[j] ?? 0) > key) {
          this.sortScratch[j + 1] = this.sortScratch[j] ?? 0;
          j--;
        }
        this.sortScratch[j + 1] = key;
      }
      const mid = activeCount >> 1;
      medianMidi =
        activeCount % 2 === 1
          ? (this.sortScratch[mid] ?? rawMidi)
          : ((this.sortScratch[mid - 1] ?? rawMidi) + (this.sortScratch[mid] ?? rawMidi)) * 0.5;
    }

    if (this.emaMidi === null) {
      this.emaMidi = medianMidi;
    } else if (this.largeJumpStreak === 0) {
      const tau = this.smoothingSec * 0.45;
      const alpha = 1 - Math.exp(-dtSec / tau);
      this.emaMidi = this.emaMidi + alpha * (medianMidi - this.emaMidi);
    }

    return 440 * 2 ** ((this.emaMidi - 69) / 12);
  }
}

export interface BleedEvaluationInput {
  detectedHz: number | null;
  rms: number;
  ref: AccompanimentReference;
  usingLoopbackAec: boolean;
}

function evaluateSpeakerBleed(
  detectedHz: number | null,
  rms: number,
  ref: AccompanimentReference,
  usingLoopbackAec: boolean,
): boolean {
  if (detectedHz === null || ref.accompanimentGain <= 0.05 || ref.activeMidis.length === 0) {
    return false;
  }

  let minAccompCents = Number.POSITIVE_INFINITY;
  let minOtherVoiceCents = Number.POSITIVE_INFINITY;

  for (let i = 0; i < ref.activeMidis.length; i++) {
    const midi = ref.activeMidis[i];
    if (midi === undefined) continue;
    const cents = Math.abs(octaveEquivalentCents(detectedHz, midi));
    if (cents < minAccompCents) minAccompCents = cents;
    if (ref.myPartMidi === null || midi !== ref.myPartMidi) {
      if (cents < minOtherVoiceCents) minOtherVoiceCents = cents;
    }
  }

  const myPartCents =
    ref.myPartMidi !== null
      ? Math.abs(octaveEquivalentCents(detectedHz, ref.myPartMidi))
      : Number.POSITIVE_INFINITY;

  const aecFactor = usingLoopbackAec ? 0.28 : 1.0;
  const dominantVocalFloor = (0.009 + ref.accompanimentGain * 0.026) * aecFactor;

  // Locking onto a non-target accompaniment voice without dominant vocal energy indicates bleed.
  if (
    minOtherVoiceCents <= 32 &&
    myPartCents > 55 &&
    ref.accompanimentGain >= 0.22 &&
    rms < dominantVocalFloor * 1.45
  ) {
    return true;
  }

  // Mirroring an audible accompaniment pitch at speaker-bleed amplitude rather than vocal prominence.
  if (minAccompCents <= 35 && rms < dominantVocalFloor) {
    return true;
  }

  return false;
}

export function isSpeakerBleedUncertain(input: BleedEvaluationInput): boolean {
  return evaluateSpeakerBleed(input.detectedHz, input.rms, input.ref, input.usingLoopbackAec);
}

/**
 * Combines vibrato smoothing, onset grace, octave-equivalent cents, and bleed gating
 * into live PitchFrame outputs.
 */
export class PitchFrameProcessor {
  private readonly smoother: VibratoCenterSmoother;
  private readonly onsetGraceMs: number;
  private readonly pocketCents: number;
  private readonly driftCents: number;
  private lastTimestampSec = -1;
  private sustainedBleedMs = 0;
  private _bleedHintRecommended = false;

  constructor(config?: PitchTrackerConfig) {
    this.smoother = new VibratoCenterSmoother(config?.smoothingMs ?? 65);
    this.onsetGraceMs = config?.onsetGraceMs ?? ONSET_GRACE_MS;
    this.pocketCents = config?.pocketCents ?? CHORAL_POCKET_CENTS;
    this.driftCents = config?.driftCents ?? DRIFT_CENTS;
  }

  get bleedHintRecommended(): boolean {
    return this._bleedHintRecommended;
  }

  reset(): void {
    this.smoother.reset();
    this.lastTimestampSec = -1;
    this.sustainedBleedMs = 0;
    this._bleedHintRecommended = false;
  }

  process(params: {
    detection: YinDetectionResult;
    timestampSec: number;
    beat: number;
    ref: AccompanimentReference;
    usingLoopbackAec: boolean;
  }): PitchFrame {
    return this.processFields(
      params.detection.hz,
      params.detection.confidence,
      params.detection.rms,
      params.timestampSec,
      params.beat,
      params.ref,
      params.usingLoopbackAec,
    );
  }

  processFields(
    hz: number | null,
    confidence: number,
    rms: number,
    timestampSec: number,
    beat: number,
    ref: AccompanimentReference,
    usingLoopbackAec: boolean,
  ): PitchFrame {
    const dtMs =
      this.lastTimestampSec >= 0 ? Math.max(0, (timestampSec - this.lastTimestampSec) * 1000) : 16;
    this.lastTimestampSec = timestampSec;

    const smoothedHz = this.smoother.push(hz, timestampSec);
    const midiFloat = smoothedHz !== null ? hzToMidiFloat(smoothedHz) : null;
    let targetMidi = ref.myPartMidi;
    const nearRelease = ref.msUntilNoteEnd !== undefined && ref.msUntilNoteEnd < 75;
    const isOnsetGrace =
      targetMidi !== null && (ref.msSinceNoteOnset < this.onsetGraceMs || nearRelease);

    const isBleedUncertain = evaluateSpeakerBleed(smoothedHz, rms, ref, usingLoopbackAec);

    if (isBleedUncertain) {
      this.sustainedBleedMs = Math.min(3000, this.sustainedBleedMs + dtMs);
      if (this.sustainedBleedMs >= 950) {
        this._bleedHintRecommended = true;
      }
    } else if (smoothedHz !== null) {
      this.sustainedBleedMs = Math.max(0, this.sustainedBleedMs - dtMs * 1.5);
    }

    let centsDelta =
      smoothedHz !== null && targetMidi !== null
        ? octaveEquivalentCents(smoothedHz, targetMidi)
        : null;

    // Bidirectional transition forgiveness: within ±110ms of a note boundary, matching either the
    // outgoing or incoming neighbor note counts in-pocket so natural early entrances and breath
    // transitions are never penalized.
    const inTransitionBoundary =
      ref.msSinceNoteOnset <= 110 ||
      (ref.msUntilNoteEnd !== undefined && ref.msUntilNoteEnd <= 110);
    if (
      smoothedHz !== null &&
      centsDelta !== null &&
      inTransitionBoundary &&
      ref.adjacentPartMidi != null &&
      Math.abs(centsDelta) > this.pocketCents
    ) {
      const adjCents = octaveEquivalentCents(smoothedHz, ref.adjacentPartMidi);
      if (Math.abs(adjCents) <= this.pocketCents) {
        centsDelta = adjCents;
        targetMidi = ref.adjacentPartMidi;
      }
    }

    let zone = classifyPitchZone(centsDelta, isBleedUncertain || smoothedHz === null);
    if (zone !== "uncertain" && centsDelta !== null) {
      const abs = Math.abs(centsDelta);
      if (abs <= this.pocketCents) zone = "in-pocket";
      else if (abs <= this.driftCents) zone = "drift";
      else zone = "off-pitch";
    }

    return {
      timestampSec,
      beat,
      detectedHz: smoothedHz,
      midiFloat,
      confidence: smoothedHz !== null ? confidence : 0,
      rms,
      targetMidi,
      centsDelta,
      zone,
      isOnsetGrace,
      isBleedUncertain,
      phraseIndex: ref.phraseIndex,
    };
  }
}
