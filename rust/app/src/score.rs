//! The song as the page uses it. The server has already checked it against `baml_src/schema.baml`.
use crate::json::Json;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum Part {
    #[default]
    Soprano,
    Alto,
    Tenor,
    Bass,
}

pub const PARTS: [Part; 4] = [Part::Soprano, Part::Alto, Part::Tenor, Part::Bass];

impl Part {
    pub fn name(self) -> &'static str {
        ["Soprano", "Alto", "Tenor", "Bass"][self as usize]
    }
    pub fn from_name(s: &str) -> Option<Part> {
        PARTS.into_iter().find(|p| p.name() == s)
    }
}

/// The four voices, then the printed notes that only the instrument plays.
pub const INSTRUMENT: usize = 4;
pub const LINES: usize = 5;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Note {
    pub start: f64,
    pub len: f64,
    pub midi: i32,
    pub articulated: bool,
    pub phrase: i32,
}

impl Note {
    pub fn end(&self) -> f64 {
        self.start + self.len
    }
}

#[derive(Clone, Debug)]
pub struct Phrase {
    pub index: i32,
    pub start: f64,
    pub end: f64,
    pub section: Option<String>,
    pub caption: Option<String>,
}

#[derive(Clone, Debug)]
pub struct Syllable {
    pub start: f64,
    pub text: String,
    pub hyphen: bool,
}

impl Syllable {
    /// A compound such as "long-expected" keeps its own hyphen in the text, so it never gets a second one.
    pub fn label(&self) -> String {
        let dash = self.hyphen && !self.text.ends_with('-');
        format!("{}{}", self.text, if dash { "-" } else { "" })
    }
}

#[derive(Clone, Debug)]
pub struct Verse {
    pub number: i32,
    pub syllables: Vec<Syllable>,
    /// Words some voices sing at beats of their own, such as an echo.
    pub own: Vec<OwnWords>,
}

/// These replace the common words between two beats.
#[derive(Clone, Debug)]
pub struct OwnWords {
    parts: Vec<Part>,
    start: f64,
    end: f64,
    syllables: Vec<Syllable>,
}

impl Verse {
    /// The verse with the words that one voice sings.
    pub fn sung_by(&self, part: Part) -> Verse {
        let mut verse = Verse { own: vec![], ..self.clone() };
        for own in self.own.iter().filter(|o| o.parts.contains(&part)) {
            verse.syllables.retain(|s| s.start < own.start - 1e-6 || s.start >= own.end - 1e-6);
            verse.syllables.extend(own.syllables.iter().cloned());
        }
        crate::small::sort(&mut verse.syllables, |s| s.start);
        verse
    }
}

pub type Lines = [Vec<Note>; LINES];

#[derive(Clone, Debug, Default)]
pub struct Score {
    pub slug: String,
    pub title: String,
    pub tune: Option<String>,
    pub composer: Option<String>,
    pub key: i32,
    pub mode: String,
    pub bar: i32,
    pub beat_unit: i32,
    pub pickup: f64,
    /// Printed bar starts for free rhythm or changing meters; replaces the constant meter.
    pub bar_starts: Vec<f64>,
    pub bpm: f64,
    pub total: f64,
    pub strophic: bool,
    pub lyrics: bool,
    pub phrases: Vec<Phrase>,
    pub lines: Lines,
    pub verses: Vec<Verse>,
    /// Notes for the verses the book sets differently, on the same beats, bars and phrases.
    pub verse_music: Vec<(Vec<i32>, Lines)>,
}

fn notes(v: &Json) -> Vec<Note> {
    let note = |n: &Json| Note {
        start: n.get("start_beat").num().unwrap_or(0.0),
        len: n.get("duration_beat").num().unwrap_or(0.0),
        midi: n.get("midi").int().unwrap_or(60),
        articulated: n.get("articulated").bool().unwrap_or(true),
        phrase: n.get("phrase_index").int().unwrap_or(0),
    };
    v.arr().iter().map(note).collect()
}

fn lines(v: &Json) -> Lines {
    let parts = v.get("parts");
    let [s, a, t, b] = PARTS.map(|p| notes(parts.get(p.name())));
    [s, a, t, b, notes(v.get("accompaniment"))]
}

fn text(v: &Json) -> Option<String> {
    v.str().map(Into::into)
}

impl Score {
    pub fn read(v: &Json) -> Score {
        let num = |k: &str, or: f64| v.get(k).num().unwrap_or(or);
        let phrase = |p: &Json| Phrase {
            index: p.get("index").int().unwrap_or(0),
            start: p.get("start_beat").num().unwrap_or(0.0),
            end: p.get("end_beat").num().unwrap_or(0.0),
            section: text(p.get("section_name")),
            caption: text(p.get("caption")),
        };
        let syllable = |s: &Json| Syllable {
            start: s.get("start_beat").num().unwrap_or(0.0),
            text: s.get("text").string(),
            hyphen: s.get("hyphen_next").bool().unwrap_or(false),
        };
        let syllables = |v: &Json| v.get("syllables").arr().iter().map(syllable).collect();
        let own = |o: &Json| OwnWords {
            parts: o.get("parts").arr().iter().filter_map(|p| Part::from_name(p.str()?)).collect(),
            start: o.get("start_beat").num().unwrap_or(0.0),
            end: o.get("end_beat").num().unwrap_or(0.0),
            syllables: syllables(o),
        };
        Score {
            slug: v.get("slug").string(),
            title: v.get("title").string(),
            tune: text(v.get("tune_name")),
            composer: text(v.get("composer")),
            key: num("key_tonic_pc", 0.0) as i32,
            mode: v.get("mode").string(),
            bar: num("beats_per_measure", 4.0) as i32,
            beat_unit: num("beat_unit", 4.0) as i32,
            pickup: num("pickup_beats", 0.0),
            bar_starts: v.get("bar_starts").arr().iter().filter_map(Json::num).collect(),
            bpm: num("default_bpm", 90.0),
            total: num("total_beats", 0.0),
            strophic: v.get("is_strophic").bool().unwrap_or(false),
            lyrics: v.get("lyrics_enabled").bool().unwrap_or(false),
            phrases: v.get("phrases").arr().iter().map(phrase).collect(),
            lines: lines(v),
            verses: (v.get("verses").arr().iter())
                .map(|s| Verse {
                    number: s.get("verse_number").int().unwrap_or(1),
                    syllables: syllables(s),
                    own: s.get("own_words").arr().iter().map(own).collect(),
                })
                .collect(),
            verse_music: (v.get("verse_music").arr().iter())
                .map(|m| (m.get("verses").arr().iter().filter_map(Json::int).collect(), lines(m)))
                .collect(),
        }
    }

    /// The notes of one verse.
    pub fn lines_for(&self, verse: i32) -> &Lines {
        let own = self.verse_music.iter().find(|m| m.0.contains(&verse));
        own.map_or(&self.lines, |m| &m.1)
    }

    pub fn notes(&self, part: Part) -> &[Note] {
        &self.lines[part as usize]
    }

    /// Score units per felt beat: compound meters group three eighths into one dotted quarter.
    pub fn units_per_beat(&self) -> f64 {
        if self.beat_unit == 8 && self.bar >= 6 && self.bar % 3 == 0 {
            3.0
        } else {
            1.0
        }
    }

    /// Start of bar `index` (0 = first full bar), or infinity past the last listed bar.
    pub fn bar_start(&self, index: usize) -> f64 {
        if self.bar_starts.is_empty() {
            self.pickup.max(0.0) + index as f64 * self.bar.max(1) as f64
        } else {
            self.bar_starts.get(index).copied().unwrap_or(f64::INFINITY)
        }
    }

    pub fn phrase_at(&self, beat: f64) -> Option<i32> {
        let inside = |p: &&Phrase| beat >= p.start - 1e-6 && beat < p.end - 1e-6;
        self.phrases.iter().find(inside).map(|p| p.index)
    }

    pub fn musical_bpm(&self, tempo: f64) -> f64 {
        musical_bpm(self.bpm, tempo)
    }

    pub fn units_per_min(&self, tempo: f64) -> f64 {
        self.musical_bpm(tempo) * self.units_per_beat()
    }

    pub fn is_minor(&self) -> bool {
        matches!(self.mode.as_str(), "minor" | "aeolian" | "phrygian")
    }
}

pub fn clamp_tempo(scale: f64) -> f64 {
    if scale.is_finite() && scale >= 0.0 {
        scale.min(100.0)
    } else {
        1.0
    }
}

pub fn musical_bpm(default: f64, tempo: f64) -> f64 {
    let base = if default.is_finite() && default > 0.0 { default } else { 90.0 };
    (base * clamp_tempo(tempo)).clamp(0.0, 2000.0)
}

/// How far a sung pitch is from a note.
pub const POCKET_CENTS: f64 = 40.0;
pub const DRIFT_CENTS: f64 = 75.0;
pub const ONSET_GRACE_MS: f64 = 100.0;

pub fn hz_to_midi(hz: f64) -> f64 {
    69.0 + 12.0 * (hz / 440.0).log2()
}

pub fn midi_to_hz(midi: f64) -> f64 {
    440.0 * 2f64.powf((midi - 69.0) / 12.0)
}

/// Signed distance from the note with octaves folded away, in [-600, 600).
pub fn cents(hz: f64, midi: i32) -> f64 {
    if hz <= 0.0 {
        return 0.0;
    }
    let raw = (hz_to_midi(hz) - midi as f64) * 100.0;
    raw - ((raw + 600.0) / 1200.0).floor() * 1200.0
}

/// JavaScript's rounding: halves go up.
pub fn round(v: f64) -> f64 {
    (v + 0.5).floor()
}

pub fn round_to(v: f64, per_unit: f64) -> f64 {
    round(v * per_unit) / per_unit
}
