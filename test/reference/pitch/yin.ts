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
} from "../../../src/shared/player-contracts.js";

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
 * Zero-GC YIN / pYIN pitch detector.
 *
 * Cost per hop is O(N log N): the YIN difference function is built from an FFT
 * cross-correlation on a ~11 kHz decimated copy of the frame (d(τ) = e₀ + e_τ − 2·r(τ)), then the
 * chosen lag is refined on the full-rate signal with a handful of direct difference sums.
 * All scratch buffers and twiddle tables are allocated once in the constructor.
 */
export class YinDetector {
  readonly windowSamples: number;
  readonly yinThreshold: number;
  readonly rmsGate: number;
  readonly confidenceGate: number;
  readonly minHz: number;
  readonly maxHz: number;

  private readonly cmndf: Float32Array;
  private readonly dec: Float64Array;
  private readonly re: Float64Array;
  private readonly im: Float64Array;

  constructor(options?: YinDetectorOptions) {
    this.windowSamples = Math.max(256, options?.windowSamples ?? DEFAULT_WINDOW_SAMPLES);
    this.yinThreshold = options?.yinThreshold ?? DEFAULT_YIN_THRESHOLD;
    this.rmsGate = options?.rmsGate ?? DEFAULT_RMS_GATE;
    this.confidenceGate = options?.confidenceGate ?? DEFAULT_CONFIDENCE_GATE;
    this.minHz = options?.minHz ?? DEFAULT_MIN_HZ;
    this.maxHz = options?.maxHz ?? DEFAULT_MAX_HZ;

    const n = this.windowSamples;
    this.cmndf = new Float32Array(Math.floor(n / 2) + 1);
    this.dec = new Float64Array(n);
    let size = 2;
    while (size < n) size <<= 1;
    this.re = new Float64Array(size);
    this.im = new Float64Array(size);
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

    // DC-removed RMS (single pass, float64) so phone mic bias never trips the energy gate.
    let sum = 0;
    let sumSq = 0;
    for (let i = 0; i < n; i++) {
      const v = frame[i] as number;
      sum += v;
      sumSq += v * v;
    }
    const mean = sum / n;
    const rms = Math.sqrt(Math.max(0, sumSq / n - mean * mean));
    out.rms = rms;

    if (rms < this.rmsGate) {
      out.hz = null;
      out.confidence = 0;
      return out;
    }

    const minLagFull = Math.max(2, Math.floor(sampleRate / this.maxHz));
    const maxLagFull = Math.min(half - 1, Math.ceil(sampleRate / this.minHz));
    if (maxLagFull <= minLagFull + 2) {
      out.hz = null;
      out.confidence = 0;
      return out;
    }
    // Coarse pass at ~11-12 kHz (48k/4, 44.1k/4): a boxcar average (nulls at multiples of the
    // coarse rate) is a cheap anti-alias for voice; the full-rate refinement below restores
    // sub-cent lag precision.
    const factor = Math.max(1, Math.floor(sampleRate / 11_025));
    const sr = sampleRate / factor;
    const m = Math.floor(n / factor);
    const w = m >> 1;
    const dec = this.dec;
    const scale = 1 / factor;
    for (let i = 0, j = 0; i < m; i++) {
      let acc = 0;
      for (let k = 0; k < factor; k++, j++) acc += frame[j] as number;
      // Run YIN from the newest edge to include fresh PCM for every lag.
      dec[m - 1 - i] = acc * scale - mean;
    }
    const minLag = Math.max(2, Math.floor(sr / this.maxHz));
    const maxLag = Math.min(w - 1, Math.ceil(sr / this.minHz));
    if (maxLag <= minLag + 2) {
      out.hz = null;
      out.confidence = 0;
      return out;
    }

    // r(τ) = Σ_{j<w} x[j]·x[j+τ] via one packed complex FFT (a = x[0..w) real, b = x[0..m) imag).
    // w + maxLag < m ≤ size, so circular wrap never reaches the lags we read.
    let size = 2;
    while (size < m) size <<= 1;
    const re = this.re;
    const im = this.im;
    for (let i = 0; i < size; i++) {
      const v = i < m ? (dec[i] as number) : 0;
      re[i] = i < w ? v : 0;
      im[i] = v;
    }
    this.fft(size);
    const halfSize = size >> 1;
    for (let k = 0; k <= halfSize; k++) {
      const k2 = (size - k) & (size - 1);
      const zr = re[k] as number;
      const zi = im[k] as number;
      const wr = re[k2] as number;
      const wi = im[k2] as number;
      const ar = (zr + wr) * 0.5;
      const ai = (zi - wi) * 0.5;
      const br = (zi + wi) * 0.5;
      const bi = (wr - zr) * 0.5;
      // P = conj(A)·B is Hermitian; store conj(P) so a forward FFT yields size·r(τ).
      const pr = ar * br + ai * bi;
      const pi = ar * bi - ai * br;
      re[k] = pr;
      im[k] = -pi;
      re[k2] = pr;
      im[k2] = pi;
    }
    this.fft(size);

    // d(τ) = e(0) + e(τ) − 2·r(τ), e(τ) = Σ_{j<w} x[τ+j]² updated as a sliding window.
    let e0 = 0;
    for (let i = 0; i < w; i++) e0 += (dec[i] as number) ** 2;
    let eTau = e0;
    const cmndf = this.cmndf;
    cmndf[0] = 1;
    let runningSum = 0;
    for (let tau = 1; tau <= maxLag; tau++) {
      eTau += (dec[tau + w - 1] as number) ** 2 - (dec[tau - 1] as number) ** 2;
      const sqDiff = Math.max(0, e0 + eTau - (2 * (re[tau] as number)) / size);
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
      refinedTau += parabola(cmndf[bestTau - 1] as number, cmndfVal, cmndf[bestTau + 1] as number);
    }

    // Full-rate refinement: descend the exact difference function from the coarse lag (a few
    // direct sums of `half` samples), then parabolic-interpolate the true minimum.
    if (factor > 1) {
      const lo = Math.max(2, minLagFull - 1);
      let c = Math.min(maxLagFull, Math.max(lo, Math.round(refinedTau * factor)));
      let dl = diffAt(frame, half, c - 1);
      let dc = diffAt(frame, half, c);
      let dr = diffAt(frame, half, c + 1);
      for (let step = 0; step <= factor; step++) {
        if (dl < dc && dl <= dr && c > lo) {
          dr = dc;
          dc = dl;
          dl = diffAt(frame, half, --c - 1);
        } else if (dr < dc && c < maxLagFull) {
          dl = dc;
          dc = dr;
          dr = diffAt(frame, half, ++c + 1);
        } else break;
      }
      refinedTau = c + parabola(dl, dc, dr);
    }

    const hz = sampleRate / refinedTau;
    if (!Number.isFinite(hz) || hz < this.minHz - 0.01 || hz > this.maxHz) {
      out.hz = null;
      out.confidence = 0;
      return out;
    }

    // Interpolation can undershoot the exact lower boundary by a fraction of a cent.
    out.hz = Math.max(this.minHz, hz);
    return out;
  }

  /** In-place radix-2 forward FFT of (re, im)[0..size), size a power of two. */
  private fft(size: number): void {
    const re = this.re;
    const im = this.im;
    for (let i = 1, j = 0; i < size; i++) {
      let bit = size >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        const tr = re[i] as number;
        re[i] = re[j] as number;
        re[j] = tr;
        const ti = im[i] as number;
        im[i] = im[j] as number;
        im[j] = ti;
      }
    }
    for (let len = 2; len <= size; len <<= 1) {
      const h = len >> 1;
      const stepR = Math.cos(Math.PI / h);
      const stepI = -Math.sin(Math.PI / h);
      let wr = 1;
      let wi = 0;
      for (let k = 0; k < h; k++) {
        for (let a = k; a < size; a += len) {
          const b = a + h;
          const xr = re[b] as number;
          const xi = im[b] as number;
          const tr = xr * wr - xi * wi;
          const ti = xr * wi + xi * wr;
          const ur = re[a] as number;
          const ui = im[a] as number;
          re[a] = ur + tr;
          im[a] = ui + ti;
          re[b] = ur - tr;
          im[b] = ui - ti;
        }
        const t = wr * stepR - wi * stepI;
        wi = wr * stepI + wi * stepR;
        wr = t;
      }
    }
  }
}

/** Vertex offset of the parabola through (−1, a), (0, b), (1, c), clamped to ±0.5. */
function parabola(a: number, b: number, c: number): number {
  const denom = 2 * (a - 2 * b + c);
  return denom > 1e-12 ? Math.max(-0.5, Math.min(0.5, (a - c) / denom)) : 0;
}

function diffAt(frame: Float32Array, len: number, tau: number): number {
  let s = 0;
  for (let j = len - tau; j < 2 * len - tau; j++) {
    const d = (frame[j] as number) - (frame[j + tau] as number);
    s += d * d;
  }
  return s;
}

/**
 * Zero-GC step-aware vibrato-center median + EMA pitch smoother (~65ms default).
 * Smooths choral vibrato on steady holds while flushing old-note history immediately on pitch steps.
 */
export class VibratoCenterSmoother {
  private readonly smoothingSec: number;
  // Allocated in the constructor (not field initializers) so Bun can tree-shake this class out
  // of the AudioWorklet bundle.
  private readonly histTimes: Float64Array;
  private readonly histMidis: Float64Array;
  private readonly sortScratch: Float64Array;
  private count = 0;
  private writeIndex = 0;
  private emaMidi: number | null = null;
  private lastTimeSec = -1;
  private largeJumpStreak = 0;

  constructor(smoothingMs = 65) {
    this.smoothingSec = Math.max(0.015, smoothingMs / 1000);
    this.histTimes = new Float64Array(SMOOTHER_CAPACITY);
    this.histMidis = new Float64Array(SMOOTHER_CAPACITY);
    this.sortScratch = new Float64Array(SMOOTHER_CAPACITY);
  }

  reset(): void {
    this.count = 0;
    this.writeIndex = 0;
    this.emaMidi = null;
    this.lastTimeSec = -1;
    this.largeJumpStreak = 0;
  }

  push(hz: number | null, timestampSec: number, confirmedStep = false): number | null {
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
      if (this.largeJumpStreak >= 2 || confirmedStep) {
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
  // A short dropout should not send a singer through the full cold-start gate.
  private lastVoice = -1;
  private acceptedHz = 0;
  private humHz = 0;
  private humLevel = 0;
  private humStart = 0;
  private readonly voicedRunHops: number;
  private voicedRun = 0;
  private lastRawHz = 0;

  constructor(config?: PitchTrackerConfig) {
    this.smoother = new VibratoCenterSmoother(config?.smoothingMs ?? 65);
    this.voicedRunHops = config?.voicedRunHops ?? 3;
    this.onsetGraceMs = config?.onsetGraceMs ?? ONSET_GRACE_MS;
    this.pocketCents = config?.pocketCents ?? CHORAL_POCKET_CENTS;
    this.driftCents = config?.driftCents ?? DRIFT_CENTS;
  }

  get bleedHintRecommended(): boolean {
    return this._bleedHintRecommended;
  }

  reset(): void {
    this.smoother.reset();
    this.voicedRun = 0;
    this.lastVoice = -1;
    this.humHz = 0;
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

    if (hz !== null) {
      const r = hz / this.lastRawHz; // within a semitone of the previous hop
      this.voicedRun = r > 0.944 && r < 1.059 ? this.voicedRun + 1 : 1;
      this.lastRawHz = hz;
      // Low, weakly periodic noise can pass three overlapping windows.
      // Require one full independent window before admitting an uncertain onset.
      const weak = hz < 180 && confidence < 0.86 && rms < 0.03;
      const cold = this.lastVoice < 0 || timestampSec - this.lastVoice > 0.09;
      const jump = Math.abs(Math.log2(hz / this.acceptedHz));
      const step = !cold && jump > 0.07 && jump < 0.62 && confidence > 0.9;
      const octave =
        this.lastVoice >= 0 && timestampSec - this.lastVoice < 0.15 && Math.abs(jump - 1) < 0.09;
      const required =
        this.voicedRunHops !== 3
          ? this.voicedRunHops
          : weak && cold
            ? 10
            : octave
              ? 16
              : step
                ? 2
                : 3;
      const moved =
        Math.abs(hz - this.humHz) > 0.06 || Math.abs(rms - this.humLevel) > 0.06 * this.humLevel;
      if (this.voicedRun === 1 || moved) {
        this.humStart = timestampSec;
        this.humHz = hz;
        this.humLevel = rms;
      }
      // Only suppress an unusually stationary, quiet electrical fundamental
      // or second harmonic. Movement in pitch or level immediately releases it.
      const stationary =
        rms < 0.02 &&
        !moved &&
        (cold || timestampSec - this.humStart > 0.45) &&
        (Math.abs(hz - 60) < 0.25 || Math.abs(hz - 100) < 0.25 || Math.abs(hz - 120) < 0.25);
      if (this.voicedRun < required || stationary) hz = null;
      else {
        this.lastVoice = timestampSec;
        this.acceptedHz = hz;
      }
    } else this.voicedRun = 0;
    const smoothedHz = this.smoother.push(
      hz,
      timestampSec,
      this.voicedRun === 2 && confidence > 0.9,
    );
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
