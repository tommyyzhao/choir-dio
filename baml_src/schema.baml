/// Canonical SATB voice part identifier.
enum PartName {
    Soprano,
    Alto,
    Tenor,
    Bass,
}

/// Severity of a musical or structural validation finding.
enum ValidationSeverity {
    Error,
    Warning,
}

/// Supported diatonic/modal scale modes for pitch-roll grid rendering.
type ScaleMode = "major" | "minor" | "dorian" | "phrygian" | "lydian" | "mixolydian" | "aeolian";

/// A single vocal note event on the 0-indexed song beat timeline.
///
/// Beat coordinate convention:
/// - `start_beat = 0.0` is the very start of playback (after any count-in).
/// - If `pickup_beats > 0`, the anacrusis occupies `[0.0, pickup_beats)` and bar 1
///   beat 1 begins at `pickup_beats`.
/// - Tied continuations across barlines or beats are split into separate `NoteEvent`s
///   with `articulated = false`.
class NoteEvent {
    start_beat: float
        @description("0-indexed musical beat from start of audio (pickup begins at 0.0)"),
    duration_beat: float @description("Note length in musical beats (> 0)"),
    midi: int @description("Concert MIDI pitch 0..127 (C4 = 60, A4 = 69)"),
    articulated: bool @description("true for fresh vocal onset; false for tied continuation"),
    phrase_index: int @description("0-based index into SongScore.phrases"),
}

/// Contiguous rehearsal phrase for navigation, A-B looping, and recap breakdown.
class Phrase {
    index: int @description("0-based sequential phrase index"),
    start_beat: float @description("Pickup-aware start beat (>= 0.0)"),
    end_beat: float @description("End beat (> start_beat)"),
    section_name: string?
        @description("Optional section pill label e.g. Verse, Refrain, Bridge, Amen"),
    caption: string?
        @description("Optional phrase-level lyric fallback when syllables are omitted"),
}

/// A single syllable anchored to a sung beat onset.
class SyllableAnchor {
    start_beat: float @description("Beat aligned to the sung note onset"),
    text: string @description("Syllable text; a trailing hyphen only where the word itself has one (long-expected)"),
    hyphen_next: bool @description("true if connected with a hyphen to the next syllable"),
}

/// Words that some voices sing at other beats than the rest, such as an echo.
class OwnWords {
    parts: PartName[],
    start_beat: float @description("From this beat they replace the common words"),
    end_beat: float,
    syllables: SyllableAnchor[],
}

/// Lyrics for one verse of a strophic or multi-verse song.
class VerseLyrics {
    verse_number: int @description("1-based verse number"),
    syllables: SyllableAnchor[],
    own_words: OwnWords[]?,
}

/// All four SATB voice lines keyed explicitly by PartName string.
class VoiceParts {
    Soprano: NoteEvent[],
    Alto: NoteEvent[],
    Tenor: NoteEvent[],
    Bass: NoteEvent[],
}

/// Notes for the verses the book sets differently, on the same beats, bars and phrases as the song.
class VerseMusic {
    verses: int[] @description("Verse numbers sung to these notes instead of SongScore.parts"),
    parts: VoiceParts,
    accompaniment: NoteEvent[]?,
}

/// Canonical score representation shared across ingestion, R2, Worker, and browser player.
class SongScore {
    slug: string @description("URL-safe lowercase kebab-case identifier"),
    title: string,
    tune_name: string?,
    composer: string?,
    key_tonic_pc: int @description("Tonic pitch class 0..11 where 0=C, 1=C#/Db, ..., 11=B"),
    mode: ScaleMode @description("Diatonic mode driving pitch-roll scale grid"),
    beats_per_measure: int @description("Time signature numerator (1..12)"),
    beat_unit: int @description("Time signature denominator (1, 2, 4, 8, or 16)"),
    pickup_beats: float @description("Anacrusis duration at [0.0, pickup_beats) before bar 1"),
    bar_starts: float[]?
        @description("Only for free rhythm or changing meters: start beat of every printed bar after the pickup; replaces the constant meter"),
    default_bpm: int @description("Tempo in beats per minute (30..240)"),
    total_beats: float @description("Total duration of the score in beats (> 0.0)"),
    is_strophic: bool
        @description("true for verse-based hymns; false for through-composed anthems"),
    lyrics_enabled: bool @description("false suppresses lyrics for copyright hygiene"),
    phrases: Phrase[],
    parts: VoiceParts,
    accompaniment: NoteEvent[]?
        @description("Printed notes that no voice sings: heard with the other voices, never drawn or scored. Chords allowed; each note articulated at full length, not split at barlines"),
    verses: VerseLyrics[],
    verse_music: VerseMusic[]?
        @description("Only when verses differ in notes, e.g. unison verses with their own keyboard part"),
}

/// Lightweight song metadata used in Home service lists and archive search.
class SongSummary {
    slug: string,
    title: string,
    tune_name: string?,
    composer: string?,
    key_tonic_pc: int,
    mode: ScaleMode,
    default_bpm: int,
    is_strophic: bool,
    has_lyrics: bool,
    verse_count: int,
    phrase_count: int,
    r2_key: string?,
    version: int,
    /// Service-set labels this song was sung in, oldest first, joined with " · ".
    services: string?,
}

/// One hymn/anthem entry inside a Sunday ServiceSet in liturgical order.
class ServiceSetSong {
    song_slug: string,
    sort_order: int,
    liturgical_role: string,
    song: SongSummary?,
}

/// A Sunday or feast-day service set (e.g. Advent 2).
class ServiceSet {
    slug: string,
    label: string,
    service_date: string,
    is_current: bool,
    songs: ServiceSetSong[],
}

/// Raw microphone frame sampled against the target note for BAML scoring.
class PitchSample {
    beat: float,
    midi_target: int,
    detected_hz: float?,
    confidence: float,
    phrase_index: int,
    ms_since_note_onset: float,
    is_bleed_uncertain: bool,
}

/// Per-phrase pitch accuracy breakdown shown in the end-of-run recap heatmap.
class PhraseScore {
    phrase_index: int,
    section_name: string?,
    accuracy_pct: float,
    voiced_frames: int,
    in_pocket_frames: int,
    mean_abs_cents: float,
}

/// Payload submitted when a rehearsal run finishes.
class PracticeRunInput {
    song_slug: string,
    part: PartName,
    mic_enabled: bool,
    accuracy_pct: float?,
    phrase_scores: PhraseScore[],
    weakest_phrase_idx: int?,
    tempo_scale: float,
    completed_at: string?,
}

/// End-of-run Rocksmith/Yousician-style recap returned to the stage UI.
class RecapSummary {
    song_slug: string,
    part: PartName,
    mic_enabled: bool,
    accuracy_pct: float,
    previous_best_pct: float?,
    personal_best_delta: float?,
    is_new_personal_best: bool,
    phrase_scores: PhraseScore[],
    weakest_phrase_idx: int?,
    weakest_phrase_label: string?,
    total_voiced_frames: int,
    summary_line: string,
}

/// Per-part practice count for anonymous Home community pulse.
class PartPracticeCount {
    part: PartName,
    count: int,
}

/// Anonymous aggregate community pulse shown on Home.
class HomePulse {
    service_slug: string,
    service_label: string,
    total_parts_rehearsed: int,
    by_part: PartPracticeCount[],
    display_text: string,
}

/// A single diagnostic finding produced by musical validation.
class ValidationIssue {
    severity: ValidationSeverity,
    code: string,
    part: PartName?,
    measure_number: int?,
    phrase_index: int?,
    beat: float?,
    message: string,
}

/// Complete musical & structural validation result for a SongScore.
class ValidationReport {
    is_valid: bool,
    error_count: int,
    warning_count: int,
    measure_count: int,
    issues: ValidationIssue[],
}

/// Parsed + validated SongScore bundle returned by SAP parsing.
class ParsedSongScore {
    score: SongScore,
    report: ValidationReport,
}

/// Entry mapping a song to a ServiceSet during admin publish.
class PublishServiceEntry {
    song_slug: string,
    sort_order: int,
    liturgical_role: string,
}

/// Admin publish payload uploaded by choir-ingest publish.
class PublishPayload {
    service_slug: string,
    service_label: string,
    service_date: string,
    make_current: bool,
    songs: SongScore[],
    entries: PublishServiceEntry[],
}
