export const PartName = {
  Soprano: "Soprano",
  Alto: "Alto",
  Tenor: "Tenor",
  Bass: "Bass",
} as const;

export type PartName = (typeof PartName)[keyof typeof PartName];

export const PART_NAMES: readonly PartName[] = [
  PartName.Soprano,
  PartName.Alto,
  PartName.Tenor,
  PartName.Bass,
];

export const ValidationSeverity = {
  Error: "Error",
  Warning: "Warning",
} as const;

export type ValidationSeverity = (typeof ValidationSeverity)[keyof typeof ValidationSeverity];

export type ScaleMode =
  | "major"
  | "minor"
  | "dorian"
  | "phrygian"
  | "lydian"
  | "mixolydian"
  | "aeolian";

export interface NoteEvent {
  start_beat: number;
  duration_beat: number;
  midi: number;
  articulated: boolean;
  phrase_index: number;
}

export interface Phrase {
  index: number;
  start_beat: number;
  end_beat: number;
  section_name?: string | null;
  caption?: string | null;
}

export interface SyllableAnchor {
  start_beat: number;
  text: string;
  hyphen_next: boolean;
}

export interface VerseLyrics {
  verse_number: number;
  syllables: SyllableAnchor[];
}

export interface VoiceParts {
  Soprano: NoteEvent[];
  Alto: NoteEvent[];
  Tenor: NoteEvent[];
  Bass: NoteEvent[];
}

export interface SongScore {
  slug: string;
  title: string;
  tune_name?: string | null;
  composer?: string | null;
  key_tonic_pc: number;
  mode: ScaleMode;
  beats_per_measure: number;
  beat_unit: number;
  pickup_beats: number;
  default_bpm: number;
  total_beats: number;
  is_strophic: boolean;
  lyrics_enabled: boolean;
  phrases: Phrase[];
  parts: VoiceParts;
  verses: VerseLyrics[];
}

export interface SongSummary {
  slug: string;
  title: string;
  tune_name?: string | null;
  composer?: string | null;
  key_tonic_pc: number;
  mode: ScaleMode;
  default_bpm: number;
  is_strophic: boolean;
  has_lyrics: boolean;
  verse_count: number;
  phrase_count: number;
  r2_key?: string | null;
  version: number;
}

export interface ServiceSetSong {
  song_slug: string;
  sort_order: number;
  liturgical_role: string;
  song?: SongSummary | null;
}

export interface ServiceSet {
  slug: string;
  label: string;
  service_date: string;
  is_current: boolean;
  songs: ServiceSetSong[];
}

export interface PitchSample {
  beat: number;
  midi_target: number;
  detected_hz?: number | null;
  confidence: number;
  phrase_index: number;
  ms_since_note_onset: number;
  is_bleed_uncertain: boolean;
}

export interface PhraseScore {
  phrase_index: number;
  section_name?: string | null;
  accuracy_pct: number;
  voiced_frames: number;
  in_pocket_frames: number;
  mean_abs_cents: number;
}

export interface PracticeRunInput {
  song_slug: string;
  part: PartName;
  mic_enabled: boolean;
  accuracy_pct?: number | null;
  phrase_scores: PhraseScore[];
  weakest_phrase_idx?: number | null;
  tempo_scale: number;
  completed_at?: string | null;
}

export interface RecapSummary {
  song_slug: string;
  part: PartName;
  mic_enabled: boolean;
  accuracy_pct: number;
  previous_best_pct?: number | null;
  personal_best_delta?: number | null;
  is_new_personal_best: boolean;
  phrase_scores: PhraseScore[];
  weakest_phrase_idx?: number | null;
  weakest_phrase_label?: string | null;
  total_voiced_frames: number;
  summary_line: string;
}

export interface PartPracticeCount {
  part: PartName;
  count: number;
}

export interface HomePulse {
  service_slug: string;
  service_label: string;
  total_parts_rehearsed: number;
  by_part: PartPracticeCount[];
  display_text: string;
}

export interface ValidationIssue {
  severity: ValidationSeverity;
  code: string;
  part?: PartName | null;
  measure_number?: number | null;
  phrase_index?: number | null;
  beat?: number | null;
  message: string;
}

export interface ValidationReport {
  is_valid: boolean;
  error_count: number;
  warning_count: number;
  measure_count: number;
  issues: ValidationIssue[];
}

export interface ParsedSongScore {
  score: SongScore;
  report: ValidationReport;
}

export interface PublishServiceEntry {
  song_slug: string;
  sort_order: number;
  liturgical_role: string;
}

export interface PublishPayload {
  service_slug: string;
  service_label: string;
  service_date: string;
  make_current: boolean;
  songs: SongScore[];
  entries: PublishServiceEntry[];
}

export interface UserProfile {
  id: number;
  email: string | null;
  display_name: string | null;
  preferred_part: PartName | null;
}

export interface PracticeRunRecord {
  id: number;
  song_slug: string;
  song_title?: string | null;
  part: PartName;
  mic_enabled: boolean;
  accuracy_pct: number | null;
  weakest_phrase_idx: number | null;
  tempo_scale: number;
  completed_at: string;
}

export interface PersonalBestRecord {
  song_slug: string;
  part: PartName;
  best_accuracy_pct: number;
  run_count: number;
  last_completed_at: string;
}

export interface HomeResponse {
  service_set: ServiceSet | null;
  pulse: HomePulse;
}

export interface SongSearchResponse {
  songs: SongSummary[];
  query: string;
}

export interface SongDetailResponse {
  song: SongSummary;
  score: SongScore;
}

export interface MeResponse {
  authenticated: boolean;
  user: UserProfile | null;
  runs: PracticeRunRecord[];
  personal_bests: PersonalBestRecord[];
}

export interface RunSubmissionBody extends PracticeRunInput {
  anon_client_id?: string | null;
  service_slug?: string | null;
  client_run_id?: string | null;
}

export interface RecordRunResponse {
  run_id: number;
  completed_at: string;
  recap: RecapSummary;
}

export interface ClaimableRun extends PracticeRunInput {
  client_run_id?: string | null;
}

export interface ClaimRunsBody {
  anon_client_id: string;
  runs?: ClaimableRun[];
  preferred_part?: PartName | null;
}

export interface ClaimRunsResponse {
  ok: true;
  claimed_count: number;
  imported_count: number;
  user: UserProfile;
}

export interface EmailOtpStartResponse {
  ok: true;
  expires_in_sec: number;
  dev_code?: string;
}

export interface EmailOtpVerifyResponse {
  ok: true;
  user: UserProfile;
  claimed_count: number;
}

/**
 * Clean deep seam exposing BAML deterministic validation, scoring, recap, and search
 * uniformly across Cloudflare Worker (WASM) and Node CLI (native N-API).
 */
export interface BamlRuntime {
  validateSongScore(score: SongScore): Promise<ValidationReport>;
  validateSongScoreSync(score: SongScore): ValidationReport;
  parseAndValidateSongScore(rawText: string): Promise<ParsedSongScore>;
  parseAndValidateSongScoreSync(rawText: string): ParsedSongScore;
  summarizeSong(
    score: SongScore,
    options?: { r2Key?: string | null; version?: number },
  ): Promise<SongSummary>;
  summarizeSongSync(
    score: SongScore,
    options?: { r2Key?: string | null; version?: number },
  ): SongSummary;
  octaveEquivalentCentsDelta(detectedHz: number, targetMidi: number): Promise<number>;
  octaveEquivalentCentsDeltaSync(detectedHz: number, targetMidi: number): number;
  scorePitchSamples(samples: PitchSample[], phrases: Phrase[]): Promise<PhraseScore[]>;
  scorePitchSamplesSync(samples: PitchSample[], phrases: Phrase[]): PhraseScore[];
  selectWeakestPhrase(phraseScores: PhraseScore[]): Promise<PhraseScore | null>;
  selectWeakestPhraseSync(phraseScores: PhraseScore[]): PhraseScore | null;
  computeRecap(
    run: PracticeRunInput,
    phrases: Phrase[],
    previousBestPct?: number | null,
  ): Promise<RecapSummary>;
  computeRecapSync(
    run: PracticeRunInput,
    phrases: Phrase[],
    previousBestPct?: number | null,
  ): RecapSummary;
  computeRecapFromSamples(input: {
    songSlug: string;
    part: PartName;
    samples: PitchSample[];
    phrases: Phrase[];
    previousBestPct?: number | null;
    tempoScale?: number;
  }): Promise<RecapSummary>;
  aggregateHomePulse(
    serviceSlug: string,
    serviceLabel: string,
    counts: PartPracticeCount[],
  ): Promise<HomePulse>;
  aggregateHomePulseSync(
    serviceSlug: string,
    serviceLabel: string,
    counts: PartPracticeCount[],
  ): HomePulse;
  searchSongs(songs: SongSummary[], query: string): Promise<SongSummary[]>;
  searchSongsSync(songs: SongSummary[], query: string): SongSummary[];
}

/**
 * Multimodal LLM transcription and repair seam used by the local Node ingestion CLI.
 */
export interface BamlIngestRuntime extends BamlRuntime {
  extractHymnPageFromBase64(input: {
    base64: string;
    mimeType: string;
    pageNumber: number;
    serviceHint?: string | null;
  }): Promise<SongScore>;
  repairHymnScoreFromBase64(input: {
    base64: string;
    mimeType: string;
    candidateJson: string;
    report: ValidationReport;
  }): Promise<SongScore>;
}

export interface BamlGeneratedSdkShape {
  validate_song_score: (score: never) => Promise<ValidationReport>;
  validate_song_score_sync: (score: never) => ValidationReport;
  ParseAndValidateSongScore: (raw_text: string) => Promise<ParsedSongScore>;
  ParseAndValidateSongScore_sync: (raw_text: string) => ParsedSongScore;
  summarize_song: (
    score: never,
    opts?: { r2_key?: string | null; version?: number },
  ) => Promise<SongSummary>;
  summarize_song_sync: (
    score: never,
    opts?: { r2_key?: string | null; version?: number },
  ) => SongSummary;
  octave_equivalent_cents_delta: (detected_hz: number, target_midi: number) => Promise<number>;
  octave_equivalent_cents_delta_sync: (detected_hz: number, target_midi: number) => number;
  score_pitch_samples: (samples: never, phrases: never) => Promise<PhraseScore[]>;
  score_pitch_samples_sync: (samples: never, phrases: never) => PhraseScore[];
  select_weakest_phrase: (phrase_scores: never) => Promise<PhraseScore | null>;
  select_weakest_phrase_sync: (phrase_scores: never) => PhraseScore | null;
  compute_recap: (
    run: never,
    phrases: never,
    opts?: { previous_best_pct?: number | null },
  ) => Promise<RecapSummary>;
  compute_recap_sync: (
    run: never,
    phrases: never,
    opts?: { previous_best_pct?: number | null },
  ) => RecapSummary;
  compute_recap_from_samples: (
    song_slug: string,
    part: never,
    samples: never,
    phrases: never,
    opts?: { previous_best_pct?: number | null; tempo_scale?: number },
  ) => Promise<RecapSummary>;
  aggregate_home_pulse: (
    service_slug: string,
    service_label: string,
    counts: never,
  ) => Promise<HomePulse>;
  aggregate_home_pulse_sync: (
    service_slug: string,
    service_label: string,
    counts: never,
  ) => HomePulse;
  search_songs: (songs: never, query: string) => Promise<SongSummary[]>;
  search_songs_sync: (songs: never, query: string) => SongSummary[];
}

export function createBamlRuntime(sdk: BamlGeneratedSdkShape): BamlRuntime {
  return {
    validateSongScore: (score) => sdk.validate_song_score(score as never),
    validateSongScoreSync: (score) => sdk.validate_song_score_sync(score as never),
    parseAndValidateSongScore: (rawText) => sdk.ParseAndValidateSongScore(rawText),
    parseAndValidateSongScoreSync: (rawText) => sdk.ParseAndValidateSongScore_sync(rawText),
    summarizeSong: (score, options) =>
      sdk.summarize_song(score as never, {
        r2_key: options?.r2Key ?? null,
        version: options?.version,
      }),
    summarizeSongSync: (score, options) =>
      sdk.summarize_song_sync(score as never, {
        r2_key: options?.r2Key ?? null,
        version: options?.version,
      }),
    octaveEquivalentCentsDelta: (detectedHz, targetMidi) =>
      sdk.octave_equivalent_cents_delta(detectedHz, targetMidi),
    octaveEquivalentCentsDeltaSync: (detectedHz, targetMidi) =>
      sdk.octave_equivalent_cents_delta_sync(detectedHz, targetMidi),
    scorePitchSamples: (samples, phrases) =>
      sdk.score_pitch_samples(samples as never, phrases as never),
    scorePitchSamplesSync: (samples, phrases) =>
      sdk.score_pitch_samples_sync(samples as never, phrases as never),
    selectWeakestPhrase: (phraseScores) => sdk.select_weakest_phrase(phraseScores as never),
    selectWeakestPhraseSync: (phraseScores) =>
      sdk.select_weakest_phrase_sync(phraseScores as never),
    computeRecap: (run, phrases, previousBestPct = null) =>
      sdk.compute_recap(run as never, phrases as never, { previous_best_pct: previousBestPct }),
    computeRecapSync: (run, phrases, previousBestPct = null) =>
      sdk.compute_recap_sync(run as never, phrases as never, {
        previous_best_pct: previousBestPct,
      }),
    computeRecapFromSamples: (input) =>
      sdk.compute_recap_from_samples(
        input.songSlug,
        input.part as never,
        input.samples as never,
        input.phrases as never,
        {
          previous_best_pct: input.previousBestPct ?? null,
          tempo_scale: input.tempoScale,
        },
      ),
    aggregateHomePulse: (serviceSlug, serviceLabel, counts) =>
      sdk.aggregate_home_pulse(serviceSlug, serviceLabel, counts as never),
    aggregateHomePulseSync: (serviceSlug, serviceLabel, counts) =>
      sdk.aggregate_home_pulse_sync(serviceSlug, serviceLabel, counts as never),
    searchSongs: (songs, query) => sdk.search_songs(songs as never, query),
    searchSongsSync: (songs, query) => sdk.search_songs_sync(songs as never, query),
  };
}

export function isPartName(value: string): value is PartName {
  return value === "Soprano" || value === "Alto" || value === "Tenor" || value === "Bass";
}

export function partShortLabel(part: PartName): "S" | "A" | "T" | "B" {
  switch (part) {
    case PartName.Soprano:
      return "S";
    case PartName.Alto:
      return "A";
    case PartName.Tenor:
      return "T";
    case PartName.Bass:
      return "B";
  }
}

export function getPartNotes(score: SongScore, part: PartName): NoteEvent[] {
  return score.parts[part];
}
