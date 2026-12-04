import {
  getPartNotes,
  PART_NAMES,
  type PartName,
  type PitchSample,
  type SongScore,
} from "../../shared/baml.js";
import type {
  AccompanimentReference,
  AudioEngine,
  AudioEngineConfig,
  PitchFrame,
  PitchTracker,
  PlaybackSnapshot,
  PlaybackTransportStatus,
  StagePlaybackState,
  TimbreId,
} from "../../shared/player-contracts.js";

const DEFAULT_CONFIG: AudioEngineConfig = {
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
};

function findPhraseIndexAtBeat(score: SongScore | null, beat: number): number {
  if (!score || score.phrases.length === 0) return 0;
  for (let i = 0; i < score.phrases.length; i++) {
    const phrase = score.phrases[i];
    if (!phrase) continue;
    if (beat >= phrase.start_beat && beat < phrase.end_beat) {
      return phrase.index;
    }
  }
  const last = score.phrases[score.phrases.length - 1];
  return last ? last.index : 0;
}

/**
 * Deterministic timer-driven fallback AudioEngine used in Wave 1 and headless environments
 * before Wave 2 wires the sampled WebAudioEngine.
 */
export class HeadlessAudioEngine implements AudioEngine {
  readonly context: AudioContext | null = null;

  private config: AudioEngineConfig;
  private score: SongScore | null = null;
  private status: PlaybackTransportStatus = "stopped";
  private anchorBeat = 0;
  private anchorTimeSec = 0;
  private countInRemaining = 0;
  private timerId: ReturnType<typeof setInterval> | null = null;
  private readonly songEndListeners = new Set<() => void>();
  private readonly stateListeners = new Set<(state: Partial<StagePlaybackState>) => void>();

  constructor(initialConfig?: Partial<AudioEngineConfig>) {
    this.config = {
      ...DEFAULT_CONFIG,
      ...initialConfig,
      audibleParts: {
        ...DEFAULT_CONFIG.audibleParts,
        ...initialConfig?.audibleParts,
      },
    };
  }

  get currentTime(): number {
    return (typeof performance !== "undefined" ? performance.now() : Date.now()) / 1000;
  }

  async loadScore(score: SongScore): Promise<void> {
    this.stop();
    this.score = score;
    this.anchorBeat = 0;
    this.emitState();
  }

  async preloadTimbre(timbre: TimbreId): Promise<void> {
    this.config = { ...this.config, timbre };
  }

  updateConfig(patch: Partial<AudioEngineConfig>): void {
    this.syncClock();
    const nextTempo = patch.tempoScale ?? this.config.tempoScale;
    this.config = {
      ...this.config,
      ...patch,
      tempoScale: nextTempo > 0 ? nextTempo : 1,
      audibleParts: patch.audibleParts
        ? { ...this.config.audibleParts, ...patch.audibleParts }
        : this.config.audibleParts,
    };
    this.emitState();
  }

  async play(fromBeat?: number): Promise<void> {
    if (!this.score) return;
    if (typeof fromBeat === "number" && Number.isFinite(fromBeat)) {
      this.anchorBeat = Math.max(0, Math.min(this.score.total_beats, fromBeat));
    } else if (this.anchorBeat >= this.score.total_beats - 0.01) {
      this.anchorBeat = 0;
    }

    const now = this.currentTime;
    this.anchorTimeSec = now;
    if (this.config.countInEnabled && this.status === "stopped") {
      this.status = "counting-in";
      this.countInRemaining = 2;
    } else {
      this.status = "playing";
      this.countInRemaining = 0;
    }

    this.ensureTimer();
    this.emitState();
  }

  pause(): void {
    if (this.status === "stopped" || this.status === "paused") return;
    this.syncClock();
    this.status = "paused";
    this.countInRemaining = 0;
    this.clearTimer();
    this.emitState();
  }

  stop(): void {
    this.status = "stopped";
    this.anchorBeat = this.config.loop ? this.config.loop.startBeat : 0;
    this.countInRemaining = 0;
    this.clearTimer();
    this.emitState();
  }

  seek(beat: number): void {
    const maxBeat = this.score?.total_beats ?? 0;
    this.anchorBeat = Math.max(0, Math.min(maxBeat, beat));
    this.anchorTimeSec = this.currentTime;
    if (this.status === "counting-in") {
      this.countInRemaining = 2;
    }
    this.emitState();
  }

  async playStartingPitch(_part: PartName, _beat?: number): Promise<void> {
    // Headless fallback has no Web Audio output; keeps interface contract complete.
  }

  getPlaybackSnapshot(): PlaybackSnapshot {
    this.syncClock();
    return {
      status: this.status,
      beat: this.anchorBeat,
      countInBeatsRemaining: this.countInRemaining,
      contextTimeSec: this.currentTime,
    };
  }

  getActiveAccompaniment(beat: number): AccompanimentReference {
    const score = this.score;
    const phraseIndex = findPhraseIndexAtBeat(score, beat);
    if (!score) {
      return {
        activeMidis: [],
        accompanimentGain: 0,
        myPartMidi: null,
        phraseIndex,
        msSinceNoteOnset: 0,
      };
    }

    const activeMidis: number[] = [];
    let myPartMidi: number | null = null;
    let msSinceNoteOnset = 0;
    const bpm = Math.max(30, score.default_bpm * this.config.tempoScale);

    for (const part of PART_NAMES) {
      const notes = getPartNotes(score, part);
      for (const note of notes) {
        if (beat >= note.start_beat && beat < note.start_beat + note.duration_beat) {
          if (this.config.audibleParts[part] && this.config.scaffoldMode !== "off") {
            if (this.config.scaffoldMode !== "solo" || part === this.config.myPart) {
              activeMidis.push(note.midi);
            }
          }
          if (part === this.config.myPart) {
            myPartMidi = note.midi;
            msSinceNoteOnset = ((beat - note.start_beat) * 60000) / bpm;
          }
          break;
        }
      }
    }

    const accompanimentGain =
      this.config.scaffoldMode === "off"
        ? 0
        : this.config.scaffoldMode === "solo"
          ? 0.7
          : this.config.scaffoldMode === "lead"
            ? 0.65
            : 0.55;

    return {
      activeMidis,
      accompanimentGain,
      myPartMidi,
      phraseIndex,
      msSinceNoteOnset,
    };
  }

  getLoopbackStream(): MediaStream | null {
    return null;
  }

  onSongEnd(listener: () => void): () => void {
    this.songEndListeners.add(listener);
    return () => {
      this.songEndListeners.delete(listener);
    };
  }

  onStateChange(listener: (state: Partial<StagePlaybackState>) => void): () => void {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  async dispose(): Promise<void> {
    this.clearTimer();
    this.songEndListeners.clear();
    this.stateListeners.clear();
  }

  private beatsPerSecond(): number {
    const bpm = this.score?.default_bpm ?? 92;
    return (bpm * this.config.tempoScale) / 60;
  }

  private syncClock(): void {
    if (this.status !== "playing" && this.status !== "counting-in") return;
    const now = this.currentTime;
    const elapsedSec = Math.max(0, now - this.anchorTimeSec);
    this.anchorTimeSec = now;
    let deltaBeats = elapsedSec * this.beatsPerSecond();

    if (this.status === "counting-in") {
      if (deltaBeats < this.countInRemaining) {
        this.countInRemaining = Math.max(0, this.countInRemaining - deltaBeats);
        return;
      }
      deltaBeats -= this.countInRemaining;
      this.countInRemaining = 0;
      this.status = "playing";
    }

    if (!this.score) return;
    let nextBeat = this.anchorBeat + deltaBeats;
    const loop = this.config.loop;
    if (loop && loop.endBeat > loop.startBeat) {
      if (nextBeat >= loop.endBeat) {
        const loopLen = loop.endBeat - loop.startBeat;
        nextBeat = loop.startBeat + ((nextBeat - loop.startBeat) % loopLen);
      }
      this.anchorBeat = nextBeat;
      return;
    }

    if (nextBeat >= this.score.total_beats) {
      this.anchorBeat = this.score.total_beats;
      this.status = "stopped";
      this.clearTimer();
      this.emitState();
      for (const listener of this.songEndListeners) {
        listener();
      }
      return;
    }

    this.anchorBeat = nextBeat;
  }

  private ensureTimer(): void {
    if (this.timerId !== null) return;
    this.timerId = setInterval(() => {
      this.syncClock();
    }, 45);
  }

  private clearTimer(): void {
    if (this.timerId !== null) {
      clearInterval(this.timerId);
      this.timerId = null;
    }
  }

  private emitState(): void {
    const effectiveBpm = Math.round((this.score?.default_bpm ?? 92) * this.config.tempoScale);
    const activePhraseIndex = findPhraseIndexAtBeat(this.score, this.anchorBeat);
    for (const listener of this.stateListeners) {
      listener({
        status: this.status,
        currentBeat: this.anchorBeat,
        countInBeatsRemaining: this.countInRemaining,
        effectiveBpm,
        activePhraseIndex,
        myPart: this.config.myPart,
        scaffoldMode: this.config.scaffoldMode,
        audibleParts: { ...this.config.audibleParts },
        timbre: this.config.timbre,
        tempoScale: this.config.tempoScale,
        countInEnabled: this.config.countInEnabled,
        loop: this.config.loop,
        samplesLoaded: true,
        samplesUsingSynthFallback: true,
      });
    }
  }
}

/**
 * Minimal PitchTracker adapter used in Wave 1 until Wave 2 connects WorkletPitchTracker.
 */
export class NoopPitchTracker implements PitchTracker {
  private active = false;
  private readonly frameListeners = new Set<(frame: PitchFrame) => void>();
  private samples: PitchSample[] = [];

  get isActive(): boolean {
    return this.active;
  }

  get usingLoopbackAec(): boolean {
    return false;
  }

  get bleedHintRecommended(): boolean {
    return false;
  }

  async start(_audioContext: AudioContext, _loopbackStream?: MediaStream | null): Promise<void> {
    this.active = true;
  }

  async stop(): Promise<void> {
    this.active = false;
  }

  updateTarget(_beat: number, _ref: AccompanimentReference): void {
    // Noop in Wave 1 headless adapter.
  }

  onFrame(listener: (frame: PitchFrame) => void): () => void {
    this.frameListeners.add(listener);
    return () => {
      this.frameListeners.delete(listener);
    };
  }

  emitExternalFrame(frame: PitchFrame): void {
    if (frame.targetMidi !== null) {
      this.samples.push({
        beat: frame.beat,
        midi_target: Math.round(frame.targetMidi),
        detected_hz: frame.detectedHz,
        confidence: frame.confidence,
        phrase_index: frame.phraseIndex ?? 0,
        ms_since_note_onset: frame.isOnsetGrace ? 0 : 120,
        is_bleed_uncertain: frame.isBleedUncertain,
      });
    }
    for (const listener of this.frameListeners) {
      listener(frame);
    }
  }

  getRecordedSamples(): PitchSample[] {
    return this.samples;
  }

  clearSamples(): void {
    this.samples = [];
  }

  async dispose(): Promise<void> {
    this.active = false;
    this.frameListeners.clear();
    this.samples = [];
  }
}
