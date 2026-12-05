import { type NoteEvent, PART_NAMES, type PartName, type SongScore } from "../../shared/baml.js";
import type {
  AccompanimentReference,
  AudioEngine,
  AudioEngineConfig,
  LoopRange,
  PlaybackSnapshot,
  PlaybackTransportStatus,
  StagePlaybackState,
  TimbreId,
} from "../../shared/player-contracts.js";
import {
  SampleBank,
  type SampleBankFetchLike,
  triggerCountInClick,
  triggerMusicalNote,
} from "./samples.js";

const BEAT_TOLERANCE = 0.02;
const COUNT_IN_BEATS = 2;
const LOOKAHEAD_SEC = 0.1;
const SCHEDULER_INTERVAL_MS = 25;

export const DEFAULT_AUDIO_ENGINE_CONFIG: AudioEngineConfig = {
  timbre: "piano",
  tempoScale: 1,
  countInEnabled: true,
  myPart: "Soprano",
  scaffoldMode: "lead",
  audibleParts: {
    Soprano: true,
    Alto: true,
    Tenor: true,
    Bass: true,
  },
  loop: null,
  sampleBaseUrl: "/samples",
};

export interface PreparedNoteEvent {
  note: NoteEvent;
  startBeat: number;
  endBeat: number;
  effectiveDurationBeat: number;
  effectiveOnsetBeat: number;
  triggerAudio: boolean;
}

export interface PreparedScore {
  score: SongScore;
  parts: Record<PartName, PreparedNoteEvent[]>;
}

export interface ScheduledNoteSlice {
  part: PartName;
  midi: number;
  scoreStartBeat: number;
  durationBeat: number;
  unwrappedStartBeat: number;
}

export interface CountInCueBeat {
  beat: number;
  offsetFromStart: number;
  accented: boolean;
  playTonicCue: boolean;
}

export interface WebAudioEngineDeps {
  createAudioContext?: () => AudioContext;
  fetchFn?: SampleBankFetchLike | null;
  nowMs?: () => number;
  visibilityTarget?: {
    readonly visibilityState?: string;
    addEventListener(type: string, listener: () => void): void;
    removeEventListener(type: string, listener: () => void): void;
  } | null;
}

function cloneConfig(config: AudioEngineConfig): AudioEngineConfig {
  return {
    ...config,
    audibleParts: { ...config.audibleParts },
    loop: config.loop ? { ...config.loop } : null,
  };
}

function clampTempoScale(tempoScale: number): number {
  if (!Number.isFinite(tempoScale) || tempoScale <= 0) return 1;
  return Math.max(0.25, Math.min(2.0, tempoScale));
}

export function computePartGain(part: PartName, config: AudioEngineConfig): number {
  if (!config.audibleParts[part]) {
    return 0;
  }
  switch (config.scaffoldMode) {
    case "off":
      return part === config.myPart ? 0 : 0.65;
    case "solo":
      return part === config.myPart ? 1.0 : 0;
    case "lead":
      return part === config.myPart ? 0.85 : 0.28;
    case "blend":
      return 0.65;
  }
}

export function prepareScoreTimeline(score: SongScore): PreparedScore {
  const preparedParts = {} as Record<PartName, PreparedNoteEvent[]>;

  for (const part of PART_NAMES) {
    const rawNotes = [...(score.parts[part] ?? [])].sort((a, b) => a.start_beat - b.start_beat);
    const prepared: PreparedNoteEvent[] = rawNotes.map((note) => ({
      note,
      startBeat: note.start_beat,
      endBeat: note.start_beat + note.duration_beat,
      effectiveDurationBeat: note.duration_beat,
      effectiveOnsetBeat: note.start_beat,
      triggerAudio: true,
    }));

    // Walk forward to link tied continuations (!articulated on identical contiguous MIDI).
    for (let i = 1; i < prepared.length; i++) {
      const prev = prepared[i - 1];
      const curr = prepared[i];
      if (!prev || !curr) continue;
      const isContiguous = Math.abs(curr.startBeat - prev.endBeat) <= BEAT_TOLERANCE;
      if (!curr.note.articulated && curr.note.midi === prev.note.midi && isContiguous) {
        curr.triggerAudio = false;
        curr.effectiveOnsetBeat = prev.effectiveOnsetBeat;
      }
    }

    // Accumulate full sustained duration onto the tie head.
    for (let i = prepared.length - 1; i >= 0; i--) {
      const curr = prepared[i];
      if (!curr || curr.triggerAudio) continue;
      for (let j = i - 1; j >= 0; j--) {
        const head = prepared[j];
        if (!head) break;
        if (head.triggerAudio) {
          head.effectiveDurationBeat = Math.max(
            head.effectiveDurationBeat,
            curr.endBeat - head.startBeat,
          );
          break;
        }
      }
    }

    preparedParts[part] = prepared;
  }

  return { score, parts: preparedParts };
}

export function normalizeLoopRange(score: SongScore, loop: LoopRange | null): LoopRange | null {
  if (!loop) return null;
  const startBeat = Math.max(0, Math.min(score.total_beats, loop.startBeat));
  const endBeat = Math.max(0, Math.min(score.total_beats, loop.endBeat));
  if (!Number.isFinite(startBeat) || !Number.isFinite(endBeat) || endBeat - startBeat <= 0.05) {
    return null;
  }
  return {
    startBeat,
    endBeat,
    phraseIndex: loop.phraseIndex,
  };
}

export function isDownbeatAtBeat(
  beat: number,
  beatsPerMeasure: number,
  pickupBeats: number,
): boolean {
  if (beatsPerMeasure <= 0) return true;
  const shifted = beat - pickupBeats;
  const mod = ((shifted % beatsPerMeasure) + beatsPerMeasure) % beatsPerMeasure;
  return mod < BEAT_TOLERANCE || beatsPerMeasure - mod < BEAT_TOLERANCE;
}

export function computeCountInCues(
  anchorBeat: number,
  beatsPerMeasure: number,
  pickupBeats: number,
  countInBeats = COUNT_IN_BEATS,
): CountInCueBeat[] {
  const cues: CountInCueBeat[] = [];
  for (let step = 0; step < countInBeats; step++) {
    const beat = anchorBeat - (countInBeats - step);
    cues.push({
      beat,
      offsetFromStart: step,
      accented: isDownbeatAtBeat(beat, beatsPerMeasure, pickupBeats),
      playTonicCue: step === 0,
    });
  }
  return cues;
}

export function mapPlayElapsedToScoreBeat(
  playStartBeat: number,
  playElapsedBeats: number,
  totalBeats: number,
  loop: LoopRange | null,
): number {
  const elapsed = Math.max(0, playElapsedBeats);
  if (!loop) {
    return Math.min(totalBeats, playStartBeat + elapsed);
  }
  const loopLen = loop.endBeat - loop.startBeat;
  if (loopLen <= 0) {
    return Math.min(totalBeats, playStartBeat + elapsed);
  }
  if (playStartBeat < loop.startBeat) {
    const preLoopSpan = loop.startBeat - playStartBeat;
    if (elapsed < preLoopSpan) {
      return playStartBeat + elapsed;
    }
    const inLoopElapsed = elapsed - preLoopSpan;
    return loop.startBeat + (inLoopElapsed % loopLen);
  }
  const startOffset =
    playStartBeat >= loop.endBeat ? 0 : Math.max(0, playStartBeat - loop.startBeat);
  return loop.startBeat + ((startOffset + elapsed) % loopLen);
}

export function findPhraseIndexAtBeat(score: SongScore | null, beat: number): number | null {
  if (!score) return null;
  for (const phrase of score.phrases) {
    if (beat >= phrase.start_beat - 1e-6 && beat < phrase.end_beat - 1e-6) {
      return phrase.index;
    }
  }
  return null;
}

export function findStartingMidiForPart(
  prepared: PreparedScore,
  part: PartName,
  beat?: number,
): number | null {
  const notes = prepared.parts[part];
  if (!notes || notes.length === 0) return null;
  if (beat === undefined) {
    return notes[0]?.note.midi ?? null;
  }
  const active = notes.find((n) => beat >= n.startBeat - 1e-6 && beat < n.endBeat - 1e-6);
  if (active) return active.note.midi;
  const upcoming = notes.find((n) => n.startBeat >= beat - 1e-6);
  return upcoming?.note.midi ?? notes[0]?.note.midi ?? null;
}

export function computeTonicCueMidi(score: SongScore, referenceMidi: number | null): number {
  const tonicPc = ((score.key_tonic_pc % 12) + 12) % 12;
  const anchor = referenceMidi ?? 60;
  const baseOctave = Math.floor(anchor / 12) * 12 + tonicPc;
  const candidates = [baseOctave - 12, baseOctave, baseOctave + 12];
  let best = baseOctave;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    const dist = Math.abs(candidate - anchor);
    if (dist < bestDist) {
      bestDist = dist;
      best = candidate;
    }
  }
  return best;
}

export function computeAccompanimentAtBeat(
  prepared: PreparedScore,
  beat: number,
  config: AudioEngineConfig,
  out?: AccompanimentReference,
): AccompanimentReference {
  const target: AccompanimentReference = out ?? {
    activeMidis: [],
    accompanimentGain: 0,
    myPartMidi: null,
    phraseIndex: null,
    msSinceNoteOnset: 0,
  };
  target.activeMidis.length = 0;

  const { score, parts } = prepared;
  if (beat < 0 || beat >= score.total_beats) {
    target.accompanimentGain = 0;
    target.myPartMidi = null;
    target.phraseIndex = null;
    target.msSinceNoteOnset = 0;
    return target;
  }

  const effectiveBpm = score.default_bpm * clampTempoScale(config.tempoScale);
  const msPerBeat = 60_000 / effectiveBpm;
  const rawLoop = config.loop;
  const loopStart =
    rawLoop &&
    Number.isFinite(rawLoop.startBeat) &&
    Number.isFinite(rawLoop.endBeat) &&
    Math.min(score.total_beats, rawLoop.endBeat) - Math.max(0, rawLoop.startBeat) > 0.05
      ? Math.max(0, Math.min(score.total_beats, rawLoop.startBeat))
      : null;

  let myPartMidi: number | null = null;
  let msSinceNoteOnset = 0;
  let maxActiveGain = 0;
  const activeMidis = target.activeMidis;

  for (let p = 0; p < PART_NAMES.length; p++) {
    const part = PART_NAMES[p];
    if (!part) continue;
    const notes = parts[part];
    let active: PreparedNoteEvent | undefined;
    for (let i = 0; i < notes.length; i++) {
      const candidate = notes[i];
      if (!candidate) continue;
      if (beat >= candidate.startBeat - 1e-6 && beat < candidate.endBeat - 1e-6) {
        active = candidate;
        break;
      }
      if (candidate.startBeat > beat + 1e-6) {
        break;
      }
    }
    if (!active) continue;

    if (part === config.myPart) {
      myPartMidi = active.note.midi;
      const onsetBeat =
        loopStart !== null && beat >= loopStart
          ? Math.max(active.effectiveOnsetBeat, loopStart)
          : active.effectiveOnsetBeat;
      msSinceNoteOnset = Math.max(0, (beat - onsetBeat) * msPerBeat);
    }

    const gain = computePartGain(part, config);
    if (gain > 0) {
      const midi = active.note.midi;
      let duplicate = false;
      for (let k = 0; k < activeMidis.length; k++) {
        if (activeMidis[k] === midi) {
          duplicate = true;
          break;
        }
      }
      if (!duplicate) {
        activeMidis.push(midi);
      }
      if (gain > maxActiveGain) {
        maxActiveGain = gain;
      }
    }
  }

  for (let i = 1; i < activeMidis.length; i++) {
    const key = activeMidis[i] as number;
    let j = i - 1;
    while (j >= 0 && (activeMidis[j] as number) > key) {
      activeMidis[j + 1] = activeMidis[j] as number;
      j--;
    }
    activeMidis[j + 1] = key;
  }

  target.accompanimentGain = activeMidis.length > 0 ? maxActiveGain : 0;
  target.myPartMidi = myPartMidi;
  target.phraseIndex = findPhraseIndexAtBeat(score, beat);
  target.msSinceNoteOnset = msSinceNoteOnset;
  return target;
}

/**
 * Collects note attack slices across an unwrapped playback beat interval [windowStart, windowEnd).
 * Respects tied continuations, mid-note initial seeks, and seamless loop boundary wrapping.
 */
export function collectScheduledSlices(params: {
  prepared: PreparedScore;
  playStartBeat: number;
  windowStartUnwrapped: number;
  windowEndUnwrapped: number;
  loop: LoopRange | null;
  includeInitialSustains?: boolean;
}): ScheduledNoteSlice[] {
  const {
    prepared,
    playStartBeat,
    windowStartUnwrapped,
    windowEndUnwrapped,
    loop,
    includeInitialSustains = false,
  } = params;
  if (windowEndUnwrapped <= windowStartUnwrapped) return [];

  const slices: ScheduledNoteSlice[] = [];
  const totalBeats = prepared.score.total_beats;

  const emitSegment = (
    segStartUnwrapped: number,
    scoreStart: number,
    scoreEnd: number,
    isLoopHeadBoundary: boolean,
    isInitialSegment: boolean,
  ): void => {
    const span = scoreEnd - scoreStart;
    if (span <= 1e-6) return;

    for (const part of PART_NAMES) {
      const notes = prepared.parts[part];
      for (let i = 0; i < notes.length; i++) {
        const entry = notes[i];
        if (!entry) continue;

        const startsInSegment =
          entry.startBeat >= scoreStart - 1e-6 && entry.startBeat < scoreEnd - 1e-6;
        const sustainsIntoStart =
          (isInitialSegment && includeInitialSustains) || isLoopHeadBoundary
            ? entry.startBeat < scoreStart - 1e-6 && entry.endBeat > scoreStart + 1e-6
            : false;

        if (!startsInSegment && !sustainsIntoStart) continue;

        if (startsInSegment) {
          const atLoopStartBoundary =
            isLoopHeadBoundary && Math.abs(entry.startBeat - scoreStart) <= BEAT_TOLERANCE;
          if (!entry.triggerAudio && !atLoopStartBoundary) {
            // Skip tied continuation unless it sits at the start of a loop pass.
            continue;
          }
          const rawEnd = entry.startBeat + entry.effectiveDurationBeat;
          const clampedEnd = loop && rawEnd > scoreEnd ? scoreEnd : Math.min(rawEnd, totalBeats);
          const durationBeat = clampedEnd - entry.startBeat;
          if (durationBeat <= 1e-5) continue;
          slices.push({
            part,
            midi: entry.note.midi,
            scoreStartBeat: entry.startBeat,
            durationBeat,
            unwrappedStartBeat: segStartUnwrapped + (entry.startBeat - scoreStart),
          });
        } else if (sustainsIntoStart) {
          const clampedEnd = loop ? Math.min(entry.endBeat, scoreEnd) : entry.endBeat;
          const durationBeat = clampedEnd - scoreStart;
          if (durationBeat <= 1e-5) continue;
          slices.push({
            part,
            midi: entry.note.midi,
            scoreStartBeat: scoreStart,
            durationBeat,
            unwrappedStartBeat: segStartUnwrapped,
          });
        }
      }
    }
  };

  if (!loop) {
    const segScoreStart = playStartBeat + windowStartUnwrapped;
    const segScoreEnd = Math.min(totalBeats, playStartBeat + windowEndUnwrapped);
    emitSegment(
      windowStartUnwrapped,
      segScoreStart,
      segScoreEnd,
      false,
      windowStartUnwrapped <= 1e-6,
    );
    return slices;
  }

  const loopLen = loop.endBeat - loop.startBeat;
  const preLoopSpan = playStartBeat < loop.startBeat ? loop.startBeat - playStartBeat : 0;
  let cursor = windowStartUnwrapped;

  if (cursor < preLoopSpan) {
    const segEndUnwrapped = Math.min(windowEndUnwrapped, preLoopSpan);
    const scoreStart = playStartBeat + cursor;
    const scoreEnd = playStartBeat + segEndUnwrapped;
    emitSegment(cursor, scoreStart, scoreEnd, false, cursor <= 1e-6);
    cursor = segEndUnwrapped;
  }

  if (cursor >= windowEndUnwrapped) {
    return slices;
  }

  const startOffset =
    playStartBeat >= loop.startBeat && playStartBeat < loop.endBeat
      ? playStartBeat - loop.startBeat
      : 0;

  while (cursor < windowEndUnwrapped - 1e-7) {
    const loopElapsed = cursor - preLoopSpan;
    const cyclePos = (startOffset + loopElapsed) % loopLen;
    const remainingInCycle = loopLen - cyclePos;
    const take = Math.min(windowEndUnwrapped - cursor, remainingInCycle);
    const scoreStart = loop.startBeat + cyclePos;
    const scoreEnd = scoreStart + take;
    const isLoopHead = Math.abs(cyclePos) <= 1e-6 && cursor > 1e-6;
    const isInitial = cursor <= 1e-6;
    emitSegment(cursor, scoreStart, scoreEnd, isLoopHead, isInitial);
    cursor += take;
  }

  return slices;
}

/**
 * Generates a compact stereo warm-sanctuary early-reflections + hall tail impulse response.
 * Deterministic PRNG ensures zero runtime network fetches and consistent acoustics.
 */
function buildSanctuaryImpulse(ctx: AudioContext): AudioBuffer | null {
  if (typeof ctx.createBuffer !== "function") return null;
  const sampleRate = ctx.sampleRate || 44_100;
  const durationSec = 0.72;
  const length = Math.max(1024, Math.floor(sampleRate * durationSec));
  const buffer = ctx.createBuffer(2, length, sampleRate);

  const earlyTaps: readonly [number, number, number][] = [
    [0.011, 0.55, 0.38],
    [0.019, 0.36, 0.52],
    [0.029, 0.4, 0.28],
    [0.043, 0.24, 0.34],
  ];

  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    let seed = ch === 0 ? 0x2f6e2b1 : 0x5c4a19d;
    let lp = 0;
    for (let i = 0; i < length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const white = (seed / 4_294_967_296) * 2 - 1;
      const t = i / sampleRate;
      // Progressive high-frequency air damping across the wooden chapel tail
      const damp = Math.min(0.92, 0.45 + t * 0.65);
      lp = lp * damp + white * (1 - damp);
      const decay = Math.exp(-t * 5.6);
      // Pre-delay 14ms so dry hammer transients stay razor-crisp
      const diffuse = t > 0.014 ? lp * decay * 0.24 : 0;
      data[i] = diffuse;
    }

    for (const [sec, gainL, gainR] of earlyTaps) {
      const idx = Math.floor(sec * sampleRate);
      if (idx > 0 && idx < length - 2) {
        const g = ch === 0 ? gainL : gainR;
        data[idx] = (data[idx] ?? 0) + g * 0.42;
        data[idx + 1] = (data[idx + 1] ?? 0) + g * 0.18;
      }
    }
  }
  return buffer;
}

export class WebAudioEngine implements AudioEngine {
  private config: AudioEngineConfig;
  private readonly deps: WebAudioEngineDeps;
  private readonly sampleBank: SampleBank;
  private prepared: PreparedScore | null = null;
  private audioCtx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private busInput: AudioNode | null = null;
  private reverbSendGain: GainNode | null = null;
  private partGains: Record<PartName, GainNode> | null = null;
  private loopbackDest: MediaStreamAudioDestinationNode | null = null;
  private loopbackPeerA: RTCPeerConnection | null = null;
  private loopbackPeerB: RTCPeerConnection | null = null;
  private loopbackAudioEl: HTMLAudioElement | null = null;
  private loopbackStream: MediaStream | null = null;
  private masterConnectedToDest = false;

  private status: PlaybackTransportStatus = "stopped";
  private pausedBeat = 0;
  private pausedCountInRemaining = 0;
  private countInTargetBeat = 0;
  private countInStartTimeSec = 0;
  private countInStartRemaining = 0;
  private playStartBeat = 0;
  private playStartTimeSec = 0;
  private scheduledUnwrappedBeat = 0;
  private includeInitialSustains = false;
  private lastEmittedPhraseIndex = -1;

  private schedulerTimer: ReturnType<typeof setInterval> | null = null;
  private readonly activeStops = new Set<() => void>();
  private readonly songEndListeners = new Set<() => void>();
  private readonly stateChangeListeners = new Set<(state: Partial<StagePlaybackState>) => void>();
  private samplesLoaded = false;
  private samplesUsingSynthFallback = true;
  private disposed = false;
  private visibilityListener: (() => void) | null = null;

  constructor(initialConfig?: Partial<AudioEngineConfig>, deps?: WebAudioEngineDeps) {
    this.deps = deps ?? {};
    this.config = {
      ...cloneConfig(DEFAULT_AUDIO_ENGINE_CONFIG),
      ...initialConfig,
      audibleParts: {
        ...DEFAULT_AUDIO_ENGINE_CONFIG.audibleParts,
        ...initialConfig?.audibleParts,
      },
      loop: initialConfig?.loop ? { ...initialConfig.loop } : null,
    };
    this.config.tempoScale = clampTempoScale(this.config.tempoScale);
    this.sampleBank = new SampleBank({
      sampleBaseUrl: this.config.sampleBaseUrl,
      fetchFn: deps?.fetchFn,
    });
    this.attachVisibilityListener();
  }

  get context(): AudioContext | null {
    return this.audioCtx;
  }

  ensureContext(): AudioContext | null {
    return this.audioCtx ?? this.tryCreateAudioContextSync();
  }

  get currentTime(): number {
    if (this.audioCtx) return this.audioCtx.currentTime;
    if (this.deps.nowMs) return this.deps.nowMs() / 1000;
    return 0;
  }

  async loadScore(score: SongScore): Promise<void> {
    this.stop();
    this.prepared = prepareScoreTimeline(score);
    this.config.loop = normalizeLoopRange(score, this.config.loop);
    this.pausedBeat = 0;
    this.lastEmittedPhraseIndex = findPhraseIndexAtBeat(score, 0) ?? 0;
    this.emitState({
      status: "stopped",
      currentBeat: 0,
      countInBeatsRemaining: 0,
      effectiveBpm: this.effectiveBpm(),
      activePhraseIndex: this.lastEmittedPhraseIndex,
      loop: this.config.loop ? { ...this.config.loop } : null,
    });
    void this.preloadTimbre(this.config.timbre).catch(() => {});
  }

  async preloadTimbre(timbre: TimbreId): Promise<void> {
    await this.sampleBank.preload(timbre, this.audioCtx);
    if (this.audioCtx && !this.sampleBank.hasDecodedSamples(timbre)) {
      await this.sampleBank.decodeCachedBytes(timbre, this.audioCtx);
    }
    const ready = this.sampleBank.hasDecodedSamples(timbre);
    this.samplesLoaded = ready;
    this.samplesUsingSynthFallback = !ready;
    this.emitState({
      samplesLoaded: ready,
      samplesUsingSynthFallback: !ready,
    });
  }

  updateConfig(patch: Partial<AudioEngineConfig>): void {
    const prevTempo = this.config.tempoScale;
    const prevTimbre = this.config.timbre;
    const prevBaseUrl = this.config.sampleBaseUrl;

    // Re-anchor active clock BEFORE changing tempo or loop so current beat never jumps.
    const tempoWillChange =
      patch.tempoScale !== undefined && clampTempoScale(patch.tempoScale) !== prevTempo;
    const loopWillChange = patch.loop !== undefined;
    const snapshotBefore = tempoWillChange || loopWillChange ? this.getPlaybackSnapshot() : null;

    if (patch.timbre !== undefined) this.config.timbre = patch.timbre;
    if (patch.tempoScale !== undefined) this.config.tempoScale = clampTempoScale(patch.tempoScale);
    if (patch.countInEnabled !== undefined) this.config.countInEnabled = patch.countInEnabled;
    if (patch.myPart !== undefined) this.config.myPart = patch.myPart;
    if (patch.scaffoldMode !== undefined) this.config.scaffoldMode = patch.scaffoldMode;
    if (patch.audibleParts !== undefined) {
      this.config.audibleParts = { ...this.config.audibleParts, ...patch.audibleParts };
    }
    if (patch.loop !== undefined) {
      this.config.loop = this.prepared
        ? normalizeLoopRange(this.prepared.score, patch.loop)
        : patch.loop
          ? { ...patch.loop }
          : null;
    }
    if (patch.sampleBaseUrl !== undefined && patch.sampleBaseUrl !== prevBaseUrl) {
      this.config.sampleBaseUrl = patch.sampleBaseUrl;
      this.sampleBank.setSampleBaseUrl(patch.sampleBaseUrl);
      this.samplesLoaded = false;
      this.samplesUsingSynthFallback = true;
    }

    this.applyPartGainsSmoothly();

    if (this.config.timbre !== prevTimbre || this.config.sampleBaseUrl !== prevBaseUrl) {
      if (this.audioCtx && this.reverbSendGain) {
        this.reverbSendGain.gain.setTargetAtTime(
          this.config.timbre === "piano" ? 0.16 : 0.1,
          this.audioCtx.currentTime,
          0.03,
        );
      }
      const ready = this.sampleBank.hasDecodedSamples(this.config.timbre);
      this.samplesLoaded = ready;
      this.samplesUsingSynthFallback = !ready;
      void this.preloadTimbre(this.config.timbre).catch(() => {});
    }

    if (
      (tempoWillChange || loopWillChange) &&
      snapshotBefore &&
      (this.status === "playing" || this.status === "counting-in")
    ) {
      const now = this.currentTime;
      this.stopActiveVoices();
      if (this.status === "counting-in") {
        this.countInStartTimeSec = now;
        this.countInStartRemaining = snapshotBefore.countInBeatsRemaining;
      } else {
        const nextLoop = this.config.loop;
        const targetBeat =
          nextLoop && snapshotBefore.beat >= nextLoop.endBeat
            ? nextLoop.startBeat
            : snapshotBefore.beat;
        this.playStartBeat = targetBeat;
        this.playStartTimeSec = now;
        this.scheduledUnwrappedBeat = 0;
        this.includeInitialSustains = loopWillChange;
        this.schedulerTick();
      }
    }

    this.emitState({
      timbre: this.config.timbre,
      tempoScale: this.config.tempoScale,
      effectiveBpm: this.effectiveBpm(),
      countInEnabled: this.config.countInEnabled,
      myPart: this.config.myPart,
      scaffoldMode: this.config.scaffoldMode,
      audibleParts: { ...this.config.audibleParts },
      loop: this.config.loop ? { ...this.config.loop } : null,
      samplesLoaded: this.samplesLoaded,
      samplesUsingSynthFallback: this.samplesUsingSynthFallback,
    });
  }

  async play(fromBeat?: number): Promise<void> {
    if (this.disposed || !this.prepared) return;
    const ctx = await this.ensureReadyAudioContext();
    await this.decodeCachedTimbreIfNeeded(this.config.timbre, ctx);

    const score = this.prepared.score;
    const loop = this.config.loop;
    const resumingPaused =
      fromBeat === undefined && this.status === "paused" && this.pausedBeat < score.total_beats;

    this.stopScheduler();
    this.stopActiveVoices();

    if (resumingPaused && this.pausedCountInRemaining > 0) {
      const now = ctx.currentTime;
      this.status = "counting-in";
      this.countInStartTimeSec = now;
      this.countInStartRemaining = this.pausedCountInRemaining;
      this.scheduleCountInClicks(now, this.pausedCountInRemaining, this.countInTargetBeat);
      this.startScheduler();
      this.emitSnapshotState();
      return;
    }

    if (resumingPaused) {
      const now = ctx.currentTime;
      const resumeBeat =
        loop && (this.pausedBeat < loop.startBeat || this.pausedBeat >= loop.endBeat)
          ? loop.startBeat
          : this.pausedBeat;
      this.status = "playing";
      this.playStartBeat = resumeBeat;
      this.playStartTimeSec = now;
      this.scheduledUnwrappedBeat = 0;
      this.includeInitialSustains = true;
      this.schedulerTick();
      this.startScheduler();
      this.emitSnapshotState();
      return;
    }

    let anchorBeat =
      fromBeat !== undefined
        ? Math.max(0, Math.min(score.total_beats, fromBeat))
        : loop
          ? loop.startBeat
          : 0;
    if (loop && anchorBeat >= loop.endBeat) {
      anchorBeat = loop.startBeat;
    }
    if (anchorBeat >= score.total_beats) {
      anchorBeat = loop ? loop.startBeat : 0;
    }

    const now = ctx.currentTime;
    if (this.config.countInEnabled) {
      this.status = "counting-in";
      this.countInTargetBeat = anchorBeat;
      this.countInStartTimeSec = now;
      this.countInStartRemaining = COUNT_IN_BEATS;
      this.pausedCountInRemaining = COUNT_IN_BEATS;
      this.scheduleCountInClicks(now, COUNT_IN_BEATS, anchorBeat);
      this.startScheduler();
      this.emitSnapshotState();
      return;
    }

    this.status = "playing";
    this.pausedCountInRemaining = 0;
    this.playStartBeat = anchorBeat;
    this.playStartTimeSec = now;
    this.scheduledUnwrappedBeat = 0;
    this.includeInitialSustains = anchorBeat > 0;
    this.schedulerTick();
    this.startScheduler();
    this.emitSnapshotState();
  }

  pause(): void {
    if (this.status !== "playing" && this.status !== "counting-in") return;
    const snap = this.getPlaybackSnapshot();
    this.stopScheduler();
    this.stopActiveVoices();
    if (this.status === "counting-in") {
      this.pausedCountInRemaining = snap.countInBeatsRemaining;
      this.pausedBeat = snap.beat;
    } else {
      this.pausedCountInRemaining = 0;
      this.pausedBeat = snap.beat;
    }
    this.status = "paused";
    this.emitState({
      status: "paused",
      currentBeat: this.pausedBeat,
      countInBeatsRemaining: this.pausedCountInRemaining,
    });
  }

  stop(): void {
    this.stopScheduler();
    this.stopActiveVoices();
    this.status = "stopped";
    this.pausedBeat = 0;
    this.pausedCountInRemaining = 0;
    this.scheduledUnwrappedBeat = 0;
    this.emitState({
      status: "stopped",
      currentBeat: 0,
      countInBeatsRemaining: 0,
    });
  }

  seek(beat: number): void {
    if (!this.prepared) return;
    const clamped = Math.max(0, Math.min(this.prepared.score.total_beats, beat));
    const wasActive = this.status === "playing" || this.status === "counting-in";

    this.pausedBeat = clamped;
    this.pausedCountInRemaining = 0;

    if (wasActive && this.audioCtx) {
      this.stopActiveVoices();
      this.status = "playing";
      this.playStartBeat = clamped;
      this.playStartTimeSec = this.audioCtx.currentTime;
      this.scheduledUnwrappedBeat = 0;
      this.includeInitialSustains = true;
      this.schedulerTick();
      this.emitSnapshotState();
      return;
    }

    this.emitState({
      currentBeat: clamped,
      countInBeatsRemaining: 0,
      activePhraseIndex: findPhraseIndexAtBeat(this.prepared.score, clamped) ?? 0,
    });
  }

  async playStartingPitch(part: PartName, beat?: number): Promise<void> {
    if (this.disposed || !this.prepared) return;
    const ctx = await this.ensureReadyAudioContext();
    await this.decodeCachedTimbreIfNeeded(this.config.timbre, ctx);

    const midi = findStartingMidiForPart(this.prepared, part, beat);
    const dest = this.busInput ?? this.masterGain;
    if (midi === null || !dest) return;

    const whenSec = ctx.currentTime + 0.01;
    const result = triggerMusicalNote({
      context: ctx,
      destination: dest,
      bank: this.sampleBank,
      timbre: this.config.timbre,
      midi,
      startTimeSec: whenSec,
      durationSec: 1.15,
      gain: 0.92,
      registerStopHandle: (stopFn) => this.trackStopHandle(stopFn),
    });
    if (!result.usedSynthFallback && !this.samplesLoaded) {
      this.samplesLoaded = true;
      this.samplesUsingSynthFallback = false;
      this.emitState({ samplesLoaded: true, samplesUsingSynthFallback: false });
    }
  }

  getPlaybackSnapshot(out?: PlaybackSnapshot): PlaybackSnapshot {
    const target: PlaybackSnapshot = out ?? {
      status: "stopped",
      beat: 0,
      countInBeatsRemaining: 0,
      contextTimeSec: 0,
    };
    const now = this.currentTime;
    const beatsPerSec = this.effectiveBpm() / 60;
    const totalBeats = this.prepared?.score.total_beats ?? 0;

    if (this.status === "counting-in") {
      const elapsedBeats = Math.max(0, (now - this.countInStartTimeSec) * beatsPerSec);
      if (elapsedBeats < this.countInStartRemaining) {
        const remaining = this.countInStartRemaining - elapsedBeats;
        target.status = "counting-in";
        target.beat = this.countInTargetBeat - remaining;
        target.countInBeatsRemaining = remaining;
        target.contextTimeSec = now;
        return target;
      }
      const playElapsed = elapsedBeats - this.countInStartRemaining;
      target.status = "playing";
      target.beat = mapPlayElapsedToScoreBeat(
        this.countInTargetBeat,
        playElapsed,
        totalBeats,
        this.config.loop,
      );
      target.countInBeatsRemaining = 0;
      target.contextTimeSec = now;
      return target;
    }

    if (this.status === "playing") {
      const playElapsed = Math.max(0, (now - this.playStartTimeSec) * beatsPerSec);
      target.status = "playing";
      target.beat = mapPlayElapsedToScoreBeat(
        this.playStartBeat,
        playElapsed,
        totalBeats,
        this.config.loop,
      );
      target.countInBeatsRemaining = 0;
      target.contextTimeSec = now;
      return target;
    }

    if (this.status === "paused") {
      target.status = "paused";
      target.beat = this.pausedBeat;
      target.countInBeatsRemaining = this.pausedCountInRemaining;
      target.contextTimeSec = now;
      return target;
    }

    target.status = "stopped";
    target.beat = this.pausedBeat;
    target.countInBeatsRemaining = 0;
    target.contextTimeSec = now;
    return target;
  }

  getActiveAccompaniment(beat: number, out?: AccompanimentReference): AccompanimentReference {
    if (!this.prepared) {
      const target: AccompanimentReference = out ?? {
        activeMidis: [],
        accompanimentGain: 0,
        myPartMidi: null,
        phraseIndex: null,
        msSinceNoteOnset: 0,
      };
      target.activeMidis.length = 0;
      target.accompanimentGain = 0;
      target.myPartMidi = null;
      target.phraseIndex = null;
      target.msSinceNoteOnset = 0;
      return target;
    }
    return computeAccompanimentAtBeat(this.prepared, beat, this.config, out);
  }

  getLoopbackStream(): MediaStream | null {
    if (this.loopbackStream) {
      const tracks = this.loopbackStream.getAudioTracks?.() ?? [];
      if (tracks.some((t) => t.readyState !== "ended")) {
        return this.loopbackStream;
      }
    }

    const ctx = this.audioCtx ?? this.tryCreateAudioContextSync();
    if (!ctx || !this.masterGain || typeof ctx.createMediaStreamDestination !== "function") {
      return null;
    }

    const dest = ctx.createMediaStreamDestination();
    this.masterGain.connect(dest);
    this.loopbackDest = dest;
    this.loopbackStream = dest.stream;

    // Spin up a local WebRTC loopback pair when available so OS/hardware AEC sees playout reference.
    if (typeof RTCPeerConnection === "function") {
      void this.setupWebRtcLoopback(dest.stream);
    }

    return this.loopbackStream;
  }

  onSongEnd(listener: () => void): () => void {
    this.songEndListeners.add(listener);
    return () => {
      this.songEndListeners.delete(listener);
    };
  }

  onStateChange(listener: (state: Partial<StagePlaybackState>) => void): () => void {
    this.stateChangeListeners.add(listener);
    return () => {
      this.stateChangeListeners.delete(listener);
    };
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.stop();
    this.detachVisibilityListener();
    this.teardownLoopback();
    this.songEndListeners.clear();
    this.stateChangeListeners.clear();

    if (this.audioCtx) {
      try {
        await this.audioCtx.close();
      } catch {
        // Ignore already closed contexts.
      }
      this.audioCtx = null;
      this.masterGain = null;
      this.busInput = null;
      this.reverbSendGain = null;
      this.partGains = null;
    }
  }

  private effectiveBpm(): number {
    const base = this.prepared?.score.default_bpm ?? 90;
    return base * clampTempoScale(this.config.tempoScale);
  }

  private tryCreateAudioContextSync(): AudioContext | null {
    if (this.audioCtx) return this.audioCtx;
    const factory =
      this.deps.createAudioContext ??
      (() => {
        const AudioCtx =
          globalThis.AudioContext ??
          (globalThis as unknown as { webkitAudioContext?: typeof AudioContext })
            .webkitAudioContext;
        if (!AudioCtx) {
          throw new Error("Web Audio API AudioContext is unavailable in this environment");
        }
        return new AudioCtx();
      });

    try {
      const ctx = factory();
      const master = ctx.createGain();
      master.gain.setValueAtTime(0.92, ctx.currentTime);
      master.connect(ctx.destination);
      this.masterConnectedToDest = true;

      // Soft-knee bus compressor prevents 4-part chord clipping while preserving warm piano dynamics.
      let busInput: AudioNode = master;
      if (typeof ctx.createDynamicsCompressor === "function") {
        const comp = ctx.createDynamicsCompressor();
        comp.threshold.setValueAtTime(-9, ctx.currentTime);
        comp.knee.setValueAtTime(18, ctx.currentTime);
        comp.ratio.setValueAtTime(3, ctx.currentTime);
        comp.attack.setValueAtTime(0.004, ctx.currentTime);
        comp.release.setValueAtTime(0.14, ctx.currentTime);
        comp.connect(master);
        busInput = comp;
      }

      // Parallel subtle wooden rehearsal-hall reverb so acoustic grand piano breathes naturally
      // without softening dry attack transients needed for rhythm & YIN pitch tracking.
      let reverbSend: GainNode | null = null;
      if (typeof ctx.createConvolver === "function") {
        const impulse = buildSanctuaryImpulse(ctx);
        if (impulse) {
          reverbSend = ctx.createGain();
          reverbSend.gain.setValueAtTime(
            this.config.timbre === "piano" ? 0.16 : 0.1,
            ctx.currentTime,
          );
          const hpf = ctx.createBiquadFilter();
          hpf.type = "highpass";
          hpf.frequency.setValueAtTime(180, ctx.currentTime);
          const convolver = ctx.createConvolver();
          convolver.buffer = impulse;
          reverbSend.connect(hpf);
          hpf.connect(convolver);
          convolver.connect(busInput);
        }
      }

      const partGains = {} as Record<PartName, GainNode>;
      for (const part of PART_NAMES) {
        const node = ctx.createGain();
        node.gain.setValueAtTime(computePartGain(part, this.config), ctx.currentTime);
        node.connect(busInput);
        if (reverbSend) {
          node.connect(reverbSend);
        }
        partGains[part] = node;
      }

      this.audioCtx = ctx;
      this.masterGain = master;
      this.busInput = busInput;
      this.reverbSendGain = reverbSend;
      this.partGains = partGains;
      return ctx;
    } catch {
      return null;
    }
  }

  private async ensureReadyAudioContext(): Promise<AudioContext> {
    const ctx = this.tryCreateAudioContextSync();
    if (!ctx) {
      throw new Error("Failed to initialize Web Audio AudioContext");
    }
    if (ctx.state === "suspended") {
      await ctx.resume();
    }
    return ctx;
  }

  private async decodeCachedTimbreIfNeeded(timbre: TimbreId, ctx: AudioContext): Promise<void> {
    if (this.sampleBank.hasDecodedSamples(timbre)) {
      if (!this.samplesLoaded) {
        this.samplesLoaded = true;
        this.samplesUsingSynthFallback = false;
        this.emitState({ samplesLoaded: true, samplesUsingSynthFallback: false });
      }
      return;
    }
    const decoded = await this.sampleBank.decodeCachedBytes(timbre, ctx);
    if (decoded) {
      this.samplesLoaded = true;
      this.samplesUsingSynthFallback = false;
      this.emitState({ samplesLoaded: true, samplesUsingSynthFallback: false });
    }
  }

  private applyPartGainsSmoothly(): void {
    if (!this.audioCtx || !this.partGains) return;
    const now = this.audioCtx.currentTime;
    for (const part of PART_NAMES) {
      const node = this.partGains[part];
      const target = computePartGain(part, this.config);
      node.gain.setTargetAtTime(target, now, 0.015);
    }
  }

  private scheduleCountInClicks(
    startTimeSec: number,
    remainingBeats: number,
    targetBeat: number,
  ): void {
    if (!this.audioCtx || !this.masterGain || !this.prepared) return;
    const score = this.prepared.score;
    const secPerBeat = 60 / this.effectiveBpm();
    const cues = computeCountInCues(targetBeat, score.beats_per_measure, score.pickup_beats);
    const elapsedAlready = COUNT_IN_BEATS - remainingBeats;

    for (const cue of cues) {
      const waitBeats = cue.offsetFromStart - elapsedAlready;
      if (waitBeats < -0.05) continue;
      const whenSec = startTimeSec + Math.max(0, waitBeats) * secPerBeat;
      triggerCountInClick(this.audioCtx, this.masterGain, whenSec, cue.accented, (fn) =>
        this.trackStopHandle(fn),
      );

      if (cue.playTonicCue) {
        const startMidi = findStartingMidiForPart(this.prepared, this.config.myPart, targetBeat);
        const tonicMidi = computeTonicCueMidi(score, startMidi);
        triggerMusicalNote({
          context: this.audioCtx,
          destination: this.masterGain,
          bank: this.sampleBank,
          timbre: this.config.timbre,
          midi: tonicMidi,
          startTimeSec: whenSec,
          durationSec: Math.min(1.4, secPerBeat * 1.8),
          gain: 0.28,
          registerStopHandle: (fn) => this.trackStopHandle(fn),
        });
        if (startMidi !== null && startMidi !== tonicMidi) {
          triggerMusicalNote({
            context: this.audioCtx,
            destination: this.masterGain,
            bank: this.sampleBank,
            timbre: this.config.timbre,
            midi: startMidi,
            startTimeSec: whenSec,
            durationSec: Math.min(1.4, secPerBeat * 1.8),
            gain: 0.24,
            registerStopHandle: (fn) => this.trackStopHandle(fn),
          });
        }
      }
    }
  }

  private startScheduler(): void {
    this.stopScheduler();
    this.schedulerTimer = setInterval(() => {
      this.schedulerTick();
    }, SCHEDULER_INTERVAL_MS);
  }

  private stopScheduler(): void {
    if (this.schedulerTimer !== null) {
      clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
  }

  private schedulerTick(): void {
    if (!this.audioCtx || !this.prepared || !this.partGains) return;
    const now = this.audioCtx.currentTime;
    const beatsPerSec = this.effectiveBpm() / 60;
    const secPerBeat = 1 / beatsPerSec;

    if (this.status === "counting-in") {
      const countInEndSec = this.countInStartTimeSec + this.countInStartRemaining * secPerBeat;
      if (now + LOOKAHEAD_SEC < countInEndSec) {
        return;
      }
      // Transition seamlessly into scheduled note lookahead at countInEndSec.
      this.status = "playing";
      this.pausedCountInRemaining = 0;
      this.playStartBeat = this.countInTargetBeat;
      this.playStartTimeSec = countInEndSec;
      this.scheduledUnwrappedBeat = 0;
      this.includeInitialSustains = this.countInTargetBeat > 0;
      this.emitState({
        status: "playing",
        currentBeat: this.countInTargetBeat,
        countInBeatsRemaining: 0,
      });
    }

    if (this.status !== "playing") return;

    const currentUnwrapped = Math.max(0, (now - this.playStartTimeSec) * beatsPerSec);
    const horizonUnwrapped = currentUnwrapped + LOOKAHEAD_SEC * beatsPerSec;
    const loop = this.config.loop;

    if (!loop) {
      const maxUnwrapped = Math.max(0, this.prepared.score.total_beats - this.playStartBeat);
      if (currentUnwrapped >= maxUnwrapped) {
        this.finishPlayback();
        return;
      }
    }

    if (horizonUnwrapped > this.scheduledUnwrappedBeat) {
      const slices = collectScheduledSlices({
        prepared: this.prepared,
        playStartBeat: this.playStartBeat,
        windowStartUnwrapped: this.scheduledUnwrappedBeat,
        windowEndUnwrapped: horizonUnwrapped,
        loop,
        includeInitialSustains: this.includeInitialSustains,
      });
      this.includeInitialSustains = false;

      let usedSynth = false;
      for (const slice of slices) {
        const startSec = this.playStartTimeSec + slice.unwrappedStartBeat * secPerBeat;
        const durationSec = slice.durationBeat * secPerBeat;
        const partDest = this.partGains[slice.part];
        const res = triggerMusicalNote({
          context: this.audioCtx,
          destination: partDest,
          bank: this.sampleBank,
          timbre: this.config.timbre,
          midi: slice.midi,
          startTimeSec: Math.max(now, startSec),
          durationSec,
          gain: 1.0,
          registerStopHandle: (fn) => this.trackStopHandle(fn),
        });
        if (res.usedSynthFallback) {
          usedSynth = true;
        }
      }

      if (usedSynth !== this.samplesUsingSynthFallback) {
        this.samplesUsingSynthFallback = usedSynth;
        this.emitState({ samplesUsingSynthFallback: usedSynth });
      }
      this.scheduledUnwrappedBeat = horizonUnwrapped;
    }

    const currentScoreBeat = mapPlayElapsedToScoreBeat(
      this.playStartBeat,
      currentUnwrapped,
      this.prepared.score.total_beats,
      loop,
    );
    const phraseIdx = findPhraseIndexAtBeat(this.prepared.score, currentScoreBeat);
    if (phraseIdx !== null && phraseIdx !== this.lastEmittedPhraseIndex) {
      this.lastEmittedPhraseIndex = phraseIdx;
      this.emitState({ activePhraseIndex: phraseIdx });
    }
  }

  private finishPlayback(): void {
    const totalBeats = this.prepared?.score.total_beats ?? 0;
    this.stopScheduler();
    this.stopActiveVoices();
    this.status = "stopped";
    this.pausedBeat = totalBeats;
    this.pausedCountInRemaining = 0;
    this.emitState({
      status: "stopped",
      currentBeat: totalBeats,
      countInBeatsRemaining: 0,
    });
    for (const listener of this.songEndListeners) {
      listener();
    }
  }

  private trackStopHandle(stopFn: () => void): void {
    this.activeStops.add(stopFn);
  }

  private stopActiveVoices(): void {
    for (const stopFn of this.activeStops) {
      stopFn();
    }
    this.activeStops.clear();
  }

  private emitSnapshotState(): void {
    const snap = this.getPlaybackSnapshot();
    const activePhraseIndex = this.prepared
      ? (findPhraseIndexAtBeat(this.prepared.score, Math.max(0, snap.beat)) ?? 0)
      : 0;
    this.lastEmittedPhraseIndex = activePhraseIndex;
    this.emitState({
      status: snap.status,
      currentBeat: snap.beat,
      countInBeatsRemaining: snap.countInBeatsRemaining,
      activePhraseIndex,
    });
  }

  private emitState(patch: Partial<StagePlaybackState>): void {
    for (const listener of this.stateChangeListeners) {
      listener(patch);
    }
  }

  private attachVisibilityListener(): void {
    const target =
      this.deps.visibilityTarget !== undefined
        ? this.deps.visibilityTarget
        : typeof document !== "undefined"
          ? document
          : null;
    if (!target) return;

    this.visibilityListener = () => {
      if (target.visibilityState === "hidden") {
        this.pause();
      }
    };
    target.addEventListener("visibilitychange", this.visibilityListener);
  }

  private detachVisibilityListener(): void {
    const target =
      this.deps.visibilityTarget !== undefined
        ? this.deps.visibilityTarget
        : typeof document !== "undefined"
          ? document
          : null;
    if (target && this.visibilityListener) {
      target.removeEventListener("visibilitychange", this.visibilityListener);
    }
    this.visibilityListener = null;
  }

  private async setupWebRtcLoopback(sourceStream: MediaStream): Promise<void> {
    try {
      const pc1 = new RTCPeerConnection();
      const pc2 = new RTCPeerConnection();
      this.loopbackPeerA = pc1;
      this.loopbackPeerB = pc2;

      pc1.onicecandidate = (e) => {
        if (e.candidate && pc2.signalingState !== "closed") {
          void pc2.addIceCandidate(e.candidate).catch(() => {});
        }
      };
      pc2.onicecandidate = (e) => {
        if (e.candidate && pc1.signalingState !== "closed") {
          void pc1.addIceCandidate(e.candidate).catch(() => {});
        }
      };

      pc2.ontrack = (event) => {
        const remoteStream = event.streams[0];
        if (!remoteStream || typeof Audio === "undefined") return;
        const audioEl = new Audio();
        audioEl.srcObject = remoteStream;
        audioEl.autoplay = true;
        this.loopbackAudioEl = audioEl;
        void audioEl
          .play()
          .then(() => {
            if (this.masterGain && this.audioCtx && this.masterConnectedToDest) {
              try {
                this.masterGain.disconnect(this.audioCtx.destination);
                this.masterConnectedToDest = false;
              } catch {
                // Keep direct destination on disconnect errors.
              }
            }
          })
          .catch(() => {
            // Autoplay blocked: keep direct AudioContext destination active.
            this.loopbackAudioEl = null;
          });
      };

      for (const track of sourceStream.getAudioTracks()) {
        pc1.addTrack(track, sourceStream);
      }

      const offer = await pc1.createOffer();
      await pc1.setLocalDescription(offer);
      await pc2.setRemoteDescription(offer);
      const answer = await pc2.createAnswer();
      await pc2.setLocalDescription(answer);
      await pc1.setRemoteDescription(answer);
    } catch {
      this.teardownLoopback();
    }
  }

  private teardownLoopback(): void {
    if (this.loopbackAudioEl) {
      this.loopbackAudioEl.pause();
      this.loopbackAudioEl.srcObject = null;
      this.loopbackAudioEl = null;
    }
    if (this.masterGain && this.audioCtx && !this.masterConnectedToDest) {
      try {
        this.masterGain.connect(this.audioCtx.destination);
        this.masterConnectedToDest = true;
      } catch {
        // Ignore if context is closing.
      }
    }
    this.loopbackPeerA?.close();
    this.loopbackPeerB?.close();
    this.loopbackPeerA = null;
    this.loopbackPeerB = null;
    if (this.loopbackDest && this.masterGain) {
      try {
        this.masterGain.disconnect(this.loopbackDest);
      } catch {
        // Ignore already disconnected destination.
      }
    }
    this.loopbackDest = null;
    this.loopbackStream = null;
  }
}
