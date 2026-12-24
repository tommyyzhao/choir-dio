//! Wire types of `baml_src/schema.baml`. Unknown fields are errors, as in BAML.
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub enum Part {
    Soprano,
    Alto,
    Tenor,
    Bass,
}

pub const PARTS: [Part; 4] = [Part::Soprano, Part::Alto, Part::Tenor, Part::Bass];

impl Part {
    pub fn label(self) -> &'static str {
        ["Soprano", "Alto", "Tenor", "Bass"][self as usize]
    }
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Major,
    Minor,
    Dorian,
    Phrygian,
    Lydian,
    Mixolydian,
    Aeolian,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Note {
    pub start_beat: f64,
    pub duration_beat: f64,
    pub midi: i64,
    pub articulated: bool,
    pub phrase_index: i64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Phrase {
    pub index: i64,
    pub start_beat: f64,
    pub end_beat: f64,
    pub section_name: Option<String>,
    pub caption: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Syllable {
    pub start_beat: f64,
    pub text: String,
    #[allow(dead_code)]
    pub hyphen_next: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OwnWords {
    pub parts: Vec<Part>,
    pub start_beat: f64,
    pub end_beat: f64,
    pub syllables: Vec<Syllable>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Verse {
    pub verse_number: i64,
    pub syllables: Vec<Syllable>,
    pub own_words: Option<Vec<OwnWords>>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "PascalCase")]
pub struct Voices {
    pub soprano: Vec<Note>,
    pub alto: Vec<Note>,
    pub tenor: Vec<Note>,
    pub bass: Vec<Note>,
}

impl Voices {
    pub fn of(&self, part: Part) -> &[Note] {
        match part {
            Part::Soprano => &self.soprano,
            Part::Alto => &self.alto,
            Part::Tenor => &self.tenor,
            Part::Bass => &self.bass,
        }
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VerseMusic {
    pub verses: Vec<i64>,
    pub parts: Voices,
    #[allow(dead_code)]
    pub accompaniment: Option<Vec<Note>>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Score {
    pub slug: String,
    pub title: String,
    pub tune_name: Option<String>,
    pub composer: Option<String>,
    pub key_tonic_pc: i64,
    pub mode: Mode,
    pub beats_per_measure: i64,
    pub beat_unit: i64,
    pub pickup_beats: f64,
    pub bar_starts: Option<Vec<f64>>,
    pub default_bpm: i64,
    pub total_beats: f64,
    pub is_strophic: bool,
    pub lyrics_enabled: bool,
    pub phrases: Vec<Phrase>,
    pub parts: Voices,
    #[allow(dead_code)]
    pub accompaniment: Option<Vec<Note>>,
    pub verses: Vec<Verse>,
    pub verse_music: Option<Vec<VerseMusic>>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SongSummary {
    pub slug: String,
    pub title: String,
    pub tune_name: Option<String>,
    pub composer: Option<String>,
    pub key_tonic_pc: i64,
    pub mode: Mode,
    pub default_bpm: i64,
    pub is_strophic: bool,
    pub has_lyrics: bool,
    pub verse_count: i64,
    pub phrase_count: i64,
    pub r2_key: Option<String>,
    pub version: i64,
    pub services: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PhraseScore {
    pub phrase_index: i64,
    pub section_name: Option<String>,
    pub accuracy_pct: f64,
    pub voiced_frames: i64,
    pub in_pocket_frames: i64,
    pub mean_abs_cents: f64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Run {
    pub song_slug: String,
    pub part: Part,
    pub mic_enabled: bool,
    pub accuracy_pct: Option<f64>,
    pub phrase_scores: Vec<PhraseScore>,
    pub weakest_phrase_idx: Option<i64>,
    #[allow(dead_code)]
    pub tempo_scale: f64,
    #[allow(dead_code)]
    pub completed_at: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct Recap {
    pub song_slug: String,
    pub part: Part,
    pub mic_enabled: bool,
    pub accuracy_pct: f64,
    pub previous_best_pct: Option<f64>,
    pub personal_best_delta: Option<f64>,
    pub is_new_personal_best: bool,
    pub phrase_scores: Vec<PhraseScore>,
    pub weakest_phrase_idx: Option<i64>,
    pub weakest_phrase_label: Option<String>,
    pub total_voiced_frames: i64,
    pub summary_line: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PartCount {
    pub part: Part,
    pub count: i64,
}

#[derive(Debug, Serialize)]
pub struct Pulse {
    pub service_slug: String,
    pub service_label: String,
    pub total_parts_rehearsed: i64,
    pub by_part: Vec<PartCount>,
    pub display_text: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub enum Severity {
    Error,
    Warning,
}

#[derive(Debug, Serialize)]
pub struct Issue {
    pub severity: Severity,
    pub code: &'static str,
    pub part: Option<Part>,
    pub measure_number: Option<i64>,
    pub phrase_index: Option<i64>,
    pub beat: Option<f64>,
    pub message: String,
}

#[derive(Debug, Serialize)]
pub struct Report {
    pub is_valid: bool,
    pub error_count: usize,
    pub warning_count: usize,
    pub measure_count: usize,
    pub issues: Vec<Issue>,
}
