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

/** Words that some voices sing at other beats than the rest, such as an echo. */
export interface OwnWords {
  parts: PartName[];
  start_beat: number;
  end_beat: number;
  syllables: SyllableAnchor[];
}

export interface VerseLyrics {
  verse_number: number;
  syllables: SyllableAnchor[];
  own_words?: OwnWords[] | null;
}

export interface VoiceParts {
  Soprano: NoteEvent[];
  Alto: NoteEvent[];
  Tenor: NoteEvent[];
  Bass: NoteEvent[];
}

/** Notes for the verses the book sets differently, on the same beats, bars and phrases. */
export interface VerseMusic {
  verses: number[];
  parts: VoiceParts;
  accompaniment?: NoteEvent[] | null;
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
  /** Printed bar starts for free rhythm or changing meters; replaces the constant meter. */
  bar_starts?: number[] | null;
  default_bpm: number;
  total_beats: number;
  is_strophic: boolean;
  lyrics_enabled: boolean;
  phrases: Phrase[];
  parts: VoiceParts;
  /** Printed notes that no voice sings; chords allowed. Heard with the other voices, never drawn or scored. */
  accompaniment?: NoteEvent[] | null;
  verses: VerseLyrics[];
  /** Only when verses differ in notes, e.g. unison verses with their own keyboard part. */
  verse_music?: VerseMusic[] | null;
}

/** One service with its songs in order, as `tools/ingest.ts` sends it. */
export interface PublishPayload {
  service_slug: string;
  service_label: string;
  service_date: string;
  make_current?: boolean;
  songs: { role: string; score: SongScore }[];
}

export interface ValidationIssue {
  severity: "Error" | "Warning";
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
