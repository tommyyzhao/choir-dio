import type {
  AudioEngine,
  AudioEngineConfig,
  PitchTracker,
  PitchTrackerConfig,
} from "../../shared/player-contracts.js";
import { WebAudioEngine } from "../audio/engine.js";
import { WorkletPitchTracker } from "../pitch/tracker.js";

export function createDefaultAudioEngine(initialConfig?: Partial<AudioEngineConfig>): AudioEngine {
  return new WebAudioEngine(initialConfig);
}

export function createDefaultPitchTracker(config?: PitchTrackerConfig): PitchTracker {
  return new WorkletPitchTracker(config);
}
