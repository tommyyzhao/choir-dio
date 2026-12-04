import {
  aggregate_home_pulse,
  aggregate_home_pulse_sync,
  compute_recap,
  compute_recap_from_samples,
  compute_recap_sync,
  octave_equivalent_cents_delta,
  octave_equivalent_cents_delta_sync,
  ParseAndValidateSongScore,
  ParseAndValidateSongScore_sync,
  type SongScore as SdkSongScore,
  score_pitch_samples,
  score_pitch_samples_sync,
  search_songs,
  search_songs_sync,
  select_weakest_phrase,
  select_weakest_phrase_sync,
  summarize_song,
  summarize_song_sync,
  validate_song_score,
  validate_song_score_sync,
} from "../gen/baml-web/baml_sdk/index.js";
import {
  type BamlGeneratedSdkShape,
  type BamlRuntime,
  createBamlRuntime,
  type SongScore as SharedSongScore,
} from "./baml.js";

const sdkShape = {
  validate_song_score,
  validate_song_score_sync,
  ParseAndValidateSongScore,
  ParseAndValidateSongScore_sync,
  summarize_song,
  summarize_song_sync,
  octave_equivalent_cents_delta,
  octave_equivalent_cents_delta_sync,
  score_pitch_samples,
  score_pitch_samples_sync,
  select_weakest_phrase,
  select_weakest_phrase_sync,
  compute_recap,
  compute_recap_sync,
  compute_recap_from_samples,
  aggregate_home_pulse,
  aggregate_home_pulse_sync,
  search_songs,
  search_songs_sync,
};

// Compile-time structural drift guard between shared types and generated BAML SDK types.
type AssertAssignable<To, _From extends To> = true;
type _VerifySongScoreMatches = AssertAssignable<SharedSongScore, SdkSongScore>;
type _VerifySdkMatches = AssertAssignable<BamlGeneratedSdkShape, typeof sdkShape>;

/**
 * BAML runtime adapter for Cloudflare Workers (`workerd` WASM build) and browsers.
 */
export const bamlWorker: BamlRuntime = createBamlRuntime(
  sdkShape as unknown as BamlGeneratedSdkShape,
);

export type * from "./baml.js";
