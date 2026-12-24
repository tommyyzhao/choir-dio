import type { PitchSample } from "../../../src/shared/baml.js";

export const CHORAL_POCKET_CENTS = 40;
export const DRIFT_CENTS = 75;
export const ONSET_GRACE_MS = 100;

export type PitchZone = "in-pocket" | "drift" | "off-pitch" | "uncertain";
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
  backend?: "auto" | "typescript";
  windowSamples?: number;
  yinThreshold?: number;
  rmsGate?: number;
  confidenceGate?: number;
  smoothingMs?: number;
  /** Consecutive voiced hops (within a semitone) before a pitch shows; default 3. */
  voicedRunHops?: number;
  onsetGraceMs?: number;
  pocketCents?: number;
  driftCents?: number;
  workletUrl?: string;
}

export interface PitchTracker {
  readonly isActive: boolean;
  readonly bleedHintRecommended: boolean;
  start(audioContext: AudioContext, options?: { allowSuspended?: boolean }): Promise<void>;
  stop(): Promise<void>;
  updateTarget(beat: number, ref: AccompanimentReference, isPlaying?: boolean): void;
  onFrame(listener: (frame: PitchFrame) => void): () => void;
  getRecordedSamples(): PitchSample[];
  clearSamples(): void;
  dispose(): Promise<void>;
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
