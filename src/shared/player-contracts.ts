import type { PartName, PitchSample, ScaleMode, SongScore } from "./baml.js";

export const CHORAL_POCKET_CENTS = 40;
export const DRIFT_CENTS = 75;
export const ONSET_GRACE_MS = 100;
export const AUDIO_SAMPLE_FORMAT = "audio/mp4" as const;

export type AudioSampleFormat = typeof AUDIO_SAMPLE_FORMAT;
export type TimbreId = "piano" | "pad";
export type ScaffoldMode = "solo" | "lead" | "blend" | "off";
export type PitchZone = "in-pocket" | "drift" | "off-pitch" | "uncertain";
export type PitchZoomMode = "my-part" | "full-satb";
export type PlaybackTransportStatus = "stopped" | "counting-in" | "playing" | "paused";
export type VoiceToggleMap = Record<PartName, boolean>;

export interface SampleManifestEntry {
  midi: number;
  url: string;
  format: AudioSampleFormat;
}

export interface SamplePackManifest {
  timbre: TimbreId;
  format: AudioSampleFormat;
  samples: SampleManifestEntry[];
}

export interface LoopRange {
  startBeat: number;
  endBeat: number;
  phraseIndex: number | null;
}

export interface AudioEngineConfig {
  timbre: TimbreId;
  tempoScale: number;
  countInEnabled: boolean;
  myPart: PartName;
  scaffoldMode: ScaffoldMode;
  audibleParts: VoiceToggleMap;
  loop: LoopRange | null;
  loopSong?: boolean;
  sampleBaseUrl?: string;
}

export interface AccompanimentReference {
  activeMidis: number[];
  accompanimentGain: number;
  myPartMidi: number | null;
  phraseIndex: number | null;
  msSinceNoteOnset: number;
  msUntilNoteEnd?: number;
  adjacentPartMidi?: number | null;
}

export interface PitchFrame {
  timestampSec: number;
  beat: number;
  detectedHz: number | null;
  midiFloat: number | null;
  confidence: number;
  rms: number;
  targetMidi: number | null;
  centsDelta: number | null;
  zone: PitchZone;
  isOnsetGrace: boolean;
  isBleedUncertain: boolean;
  phraseIndex: number | null;
}

export interface PitchTrackerConfig {
  windowSamples?: number;
  yinThreshold?: number;
  rmsGate?: number;
  confidenceGate?: number;
  smoothingMs?: number;
  onsetGraceMs?: number;
  pocketCents?: number;
  driftCents?: number;
  workletUrl?: string;
}

export interface PitchTracker {
  readonly isActive: boolean;
  readonly usingLoopbackAec: boolean;
  readonly bleedHintRecommended: boolean;
  start(
    audioContext: AudioContext,
    loopbackStream?: MediaStream | null,
    options?: { allowSuspended?: boolean },
  ): Promise<void>;
  stop(): Promise<void>;
  updateTarget(beat: number, ref: AccompanimentReference, isPlaying?: boolean): void;
  onFrame(listener: (frame: PitchFrame) => void): () => void;
  getRecordedSamples(): PitchSample[];
  clearSamples(): void;
  dispose(): Promise<void>;
}

export interface PlaybackSnapshot {
  status: PlaybackTransportStatus;
  beat: number;
  verseNumber?: number;
  countInBeatsRemaining: number;
  contextTimeSec: number;
}

export interface StagePlaybackState {
  status: PlaybackTransportStatus;
  currentBeat: number;
  countInBeatsRemaining: number;
  effectiveBpm: number;
  activePhraseIndex: number;
  activeVerseNumber: number;
  myPart: PartName;
  scaffoldMode: ScaffoldMode;
  audibleParts: VoiceToggleMap;
  timbre: TimbreId;
  tempoScale: number;
  countInEnabled: boolean;
  zoomMode: PitchZoomMode;
  micEnabled: boolean;
  loop: LoopRange | null;
  samplesLoaded: boolean;
  samplesUsingSynthFallback: boolean;
}

export interface AudioEngine {
  readonly context: AudioContext | null;
  readonly currentTime: number;
  ensureContext(): AudioContext | null;
  loadScore(score: SongScore): Promise<void>;
  preloadTimbre(timbre: TimbreId): Promise<void>;
  updateConfig(patch: Partial<AudioEngineConfig>): void;
  play(fromBeat?: number): Promise<void>;
  pause(): void;
  stop(): void;
  seek(beat: number): void;
  playStartingPitch(part: PartName, beat?: number): Promise<void>;
  getPlaybackSnapshot(): PlaybackSnapshot;
  getActiveAccompaniment(beat: number): AccompanimentReference;
  getLoopbackStream(): MediaStream | null;
  onSongEnd(listener: () => void): () => void;
  onStateChange(listener: (state: Partial<StagePlaybackState>) => void): () => void;
  dispose(): Promise<void>;
}

const MODE_INTERVALS: Record<ScaleMode, readonly number[]> = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  aeolian: [0, 2, 3, 5, 7, 8, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  lydian: [0, 2, 4, 6, 7, 9, 11],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
};

const NOTE_NAMES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"] as const;

export function getDiatonicPitchClasses(tonicPc: number, mode: ScaleMode): number[] {
  const normalizedTonic = ((tonicPc % 12) + 12) % 12;
  return MODE_INTERVALS[mode].map((offset) => (normalizedTonic + offset) % 12);
}

export function midiToNoteName(midi: number): string {
  const rounded = Math.round(midi);
  const pc = ((rounded % 12) + 12) % 12;
  const octave = Math.floor(rounded / 12) - 1;
  return `${NOTE_NAMES[pc]}${octave}`;
}

export function midiToHz(midi: number): number {
  return 440 * 2 ** ((midi - 69) / 12);
}

export function hzToMidiFloat(hz: number): number {
  return 69 + 12 * Math.log2(hz / 440);
}

export function octaveEquivalentCents(detectedHz: number, targetMidi: number): number {
  if (detectedHz <= 0) return 0;
  const rawCents = (hzToMidiFloat(detectedHz) - targetMidi) * 100;
  return rawCents - Math.floor((rawCents + 600) / 1200) * 1200;
}

export function classifyPitchZone(centsDelta: number | null, isUncertain: boolean): PitchZone {
  if (isUncertain || centsDelta === null || !Number.isFinite(centsDelta)) {
    return "uncertain";
  }
  const abs = Math.abs(centsDelta);
  if (abs <= CHORAL_POCKET_CENTS) return "in-pocket";
  if (abs <= DRIFT_CENTS) return "drift";
  return "off-pitch";
}
