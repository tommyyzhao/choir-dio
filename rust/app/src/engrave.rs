//! Lays a song out as sheet music: where every line, note, word and bar goes, in the screen's own units.
use crate::small::sort;
use crate::score::{round, round_to, Lines, Note, Part, Score, Verse};
use std::ops::Range;

#[derive(Clone, Copy, Debug)]
pub struct Options {
    /// The small picture on a song card: the singer's line alone, two bars, no words.
    pub thumbnail: bool,
    pub part: Part,
    /// Two staves with all four voices rather than the singer's staff.
    pub grand: bool,
    pub verse: Option<i32>,
    /// Print only that verse's words. Spacing still makes room for all of them.
    pub verse_only: bool,
    /// Leave out the music from this beat on, such as an Amen kept for the last verse.
    pub max_beats: Option<f64>,
    pub width: f64,
    pub repeat_end: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Clef {
    Treble,
    /// Sounds an octave lower than written, for tenors.
    Treble8,
    Bass,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Accidental {
    Sharp,
    Flat,
    Natural,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Rhythm {
    Whole,
    Half,
    Quarter,
    Eighth,
    Sixteenth,
}

impl Rhythm {
    pub fn flags(self) -> u8 {
        match self {
            Rhythm::Eighth => 1,
            Rhythm::Sixteenth => 2,
            _ => 0,
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct KeySignature {
    /// Sharps if positive, flats if negative.
    pub fifths: i32,
    /// How the key alters each letter, C first.
    pub alterations: [i32; 7],
    /// Where the signs sit, as diatonic steps.
    pub treble_steps: &'static [i32],
    pub bass_steps: &'static [i32],
}

pub fn resolve_key_signature(tonic: i32, mode: &str) -> KeySignature {
    let shift = match mode {
        "minor" | "aeolian" => 3,
        "dorian" => 10,
        "phrygian" => 8,
        "lydian" => 7,
        "mixolydian" => 5,
        _ => 0,
    };
    // Each sharp moves the major key up a fifth.
    let up = (tonic.rem_euclid(12) + shift) * 7 % 12;
    let fifths = if up > 6 { up - 12 } else { up };
    let count = fifths.unsigned_abs() as usize;
    let (order, treble, bass): (_, &[i32; 7], &[i32; 7]) = if fifths < 0 {
        ([6, 2, 5, 1, 4, 0, 3], &[41, 44, 40, 43, 39, 42, 38], &[27, 30, 26, 29, 25, 28, 24])
    } else {
        ([3, 0, 4, 1, 5, 2, 6], &[45, 42, 46, 43, 40, 44, 41], &[31, 28, 32, 29, 26, 30, 27])
    };
    let mut alterations = [0; 7];
    for &letter in &order[..count] {
        alterations[letter] = fifths.signum();
    }
    KeySignature { fifths, alterations, treble_steps: &treble[..count], bass_steps: &bass[..count] }
}

#[derive(Clone, Copy, Debug)]
pub struct ClefSpec {
    pub clef: Clef,
    /// 0 is the upper or only staff, 1 the lower one.
    pub staff: usize,
    pub bottom_step: i32,
    /// Steps a note is written above where it sounds.
    pub shift: i32,
}

pub fn clef_for_part(part: Part, grand: bool) -> ClefSpec {
    let spec = |clef, staff, bottom_step, shift| ClefSpec { clef, staff, bottom_step, shift };
    match part {
        Part::Soprano | Part::Alto => spec(Clef::Treble, 0, 37, 0),
        Part::Tenor | Part::Bass if grand => spec(Clef::Bass, 1, 25, 0),
        Part::Tenor => spec(Clef::Treble8, 0, 37, 7),
        Part::Bass => spec(Clef::Bass, 0, 25, 0),
    }
}

/// The diatonic step and alteration a pitch is written with. Out of the key, hymnals raise the first, fourth
/// and fifth of the scale and lower the others, except the second when it `rises` to the third.
fn spell(midi: i32, key: &KeySignature, rises: bool) -> (i32, i32) {
    const NATURAL: [i32; 7] = [0, 2, 4, 5, 7, 9, 11];
    let above_tonic = (midi - key.fifths * 7).rem_euclid(12);
    let way = if matches!(above_tonic, 1 | 6 | 8) || (above_tonic == 3 && rises) { 1 } else { -1 };
    (0..3)
        .find_map(|pass| {
            (0..7).find_map(|letter| {
                let own = key.alterations[letter];
                let alter = [own, own + way, 0][pass];
                (alter.abs() < 2 && (NATURAL[letter] + alter - midi).rem_euclid(12) == 0)
                    .then(|| ((midi - alter).div_euclid(12) * 7 + letter as i32, alter))
            })
        })
        .unwrap_or((midi.div_euclid(12) * 7, 0))
}

/// The note value and whether it is dotted.
fn rhythm(len: f64, beat_unit: i32) -> (Rhythm, bool) {
    let q = len * if beat_unit > 0 { 4.0 / beat_unit as f64 } else { 1.0 };
    match q {
        q if q >= 3.75 => (Rhythm::Whole, q >= 5.5),
        q if q >= 2.75 => (Rhythm::Half, true),
        q if q >= 1.75 => (Rhythm::Half, false),
        q if q >= 1.35 => (Rhythm::Quarter, true),
        q if q >= 0.82 => (Rhythm::Quarter, false),
        q if q >= 0.65 => (Rhythm::Eighth, true),
        q if q >= 0.38 => (Rhythm::Eighth, false),
        _ => (Rhythm::Sixteenth, false),
    }
}

#[derive(Clone, Debug)]
pub struct Measure {
    /// 0 is the pickup.
    pub number: usize,
    pub start: f64,
    pub end: f64,
    pub x0: f64,
    pub content_x0: f64,
    pub content_x1: f64,
    pub x1: f64,
    /// `[beat, x]` of each sung beat, first to last beat of the bar. Not even: words need their room.
    pub anchors: Vec<[f64; 2]>,
    pub is_final: bool,
    pub repeat_end: bool,
    /// Goes on in the next line, so no bar line ends it.
    pub open: bool,
}

impl Measure {
    pub fn beat_to_x(&self, beat: f64) -> f64 {
        interpolate(&self.anchors, 0, beat)
    }

    fn holds(&self, beat: f64, last: bool) -> bool {
        beat >= self.start - 0.001 && (beat < self.end - 0.001 || last)
    }
}

/// Reads the other column of the anchors at `value` in column `from`, stopping at both ends.
fn interpolate(anchors: &[[f64; 2]], from: usize, value: f64) -> f64 {
    let to = 1 - from;
    let mut i = 1;
    while i + 1 < anchors.len() && value > anchors[i][from] {
        i += 1;
    }
    let Some(b) = anchors.get(i) else { return anchors.first().map_or(0.0, |a| a[to]) };
    let a = anchors[i - 1];
    let t = (value - a[from]) / (b[from] - a[from]).max(0.001);
    a[to] + t.clamp(0.0, 1.0) * (b[to] - a[to])
}

#[derive(Clone, Copy, Debug)]
pub struct Staff {
    pub clef: Clef,
    pub bottom_step: i32,
    /// The five lines, bottom first.
    pub lines: [f64; 5],
}

#[derive(Clone, Debug)]
pub struct SheetNote {
    pub part: Part,
    pub mine: bool,
    pub start: f64,
    pub end: f64,
    midi: i32,
    step: i32,
    articulated: bool,
    pub accidental: Option<Accidental>,
    pub rhythm: Rhythm,
    pub dotted: bool,
    pub stem_up: bool,
    pub x: f64,
    pub y: f64,
    pub stem_x: f64,
    /// Far end of the stem; the near end is the notehead's `y`.
    pub stem_y: f64,
    pub beamed: bool,
    pub ledger_ys: Vec<f64>,
    /// Another voice draws this notehead; this one adds only its stem.
    pub shares_head: bool,
}

#[derive(Clone, Copy, Debug)]
pub struct Rest {
    /// Never shorter than an eighth.
    pub rhythm: Rhythm,
    pub x: f64,
    pub y: f64,
}

#[derive(Clone, Copy, Debug)]
pub struct Beam {
    pub part: Part,
    pub mine: bool,
    pub x1: f64,
    pub y1: f64,
    pub x2: f64,
    pub y2: f64,
    /// The second beam, which joins only sixteenths.
    pub second: bool,
    pub stem_up: bool,
}

#[derive(Clone, Copy, Debug)]
pub struct Tie {
    pub part: Part,
    pub mine: bool,
    pub x1: f64,
    pub y1: f64,
    pub x2: f64,
    pub y2: f64,
    pub above: bool,
}

#[derive(Clone, Debug)]
pub struct Lyric {
    pub text: String,
    pub verse: i32,
    pub active: bool,
    /// The "2." in front of a stacked verse, not a sung word.
    pub is_number: bool,
    pub start: f64,
    pub end: f64,
    pub x: f64,
    pub y: f64,
}

#[derive(Clone, Debug)]
pub struct Label {
    pub text: String,
    pub x: f64,
    pub y: f64,
}

#[derive(Clone, Debug)]
pub struct System {
    pub y: f64,
    pub height: f64,
    pub start: f64,
    pub end: f64,
    pub left_x: f64,
    pub right_x: f64,
    pub clef_x: f64,
    pub key_x: f64,
    pub time_x: f64,
    pub show_time: bool,
    pub measures: Vec<Measure>,
    pub staves: Vec<Staff>,
    pub notes: Vec<SheetNote>,
    pub rests: Vec<Rest>,
    pub beams: Vec<Beam>,
    pub ties: Vec<Tie>,
    pub lyrics: Vec<Lyric>,
    /// Section names, where each section starts.
    pub labels: Vec<Label>,
}

impl System {
    /// The word of a stacked verse at a point under the staves (the first word for a verse number).
    pub fn lyric_at(&self, x: f64, y: f64) -> Option<&Lyric> {
        // Text hangs from its baseline and lines are 13.5 apart.
        let near = self.lyrics.iter().filter(|l| !l.is_number && (y - (l.y - 4.0)).abs() <= 6.8);
        near.min_by(|a, b| (a.x - x).abs().total_cmp(&(b.x - x).abs()))
    }

    fn beat_to_x(&self, beat: f64, outside: f64) -> f64 {
        let last = self.measures.len().saturating_sub(1);
        let mut bars = self.measures.iter().enumerate();
        let bar = bars.find(|(i, m)| m.holds(beat, *i == last && beat <= m.end + 0.001));
        bar.map_or(outside, |(_, m)| m.beat_to_x(beat))
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Playhead {
    pub system: usize,
    pub x: f64,
    pub top: f64,
    pub bottom: f64,
}

#[derive(Clone, Debug)]
pub struct Sheet {
    pub width: f64,
    pub height: f64,
    pub grand: bool,
    pub key: KeySignature,
    pub bar: i32,
    pub beat_unit: i32,
    /// Half the distance between staff lines.
    pub gap: f64,
    pub systems: Vec<System>,
    total: f64,
}

impl Sheet {
    pub fn beat_to_position(&self, beat: f64) -> Option<Playhead> {
        self.systems.iter().enumerate().find_map(|(system, s)| {
            let last = system + 1 == self.systems.len();
            if !(beat >= s.start - 0.001 && (beat < s.end - 0.001 || last)) {
                return None;
            }
            let at = beat.min(s.end).max(s.start);
            let mut bars = s.measures.iter().enumerate();
            let (_, m) = bars.find(|(i, m)| m.holds(at, i + 1 == s.measures.len()))?;
            Some(Playhead {
                system,
                x: m.beat_to_x(at),
                top: s.staves.first()?.lines[4] - 8.0,
                bottom: s.staves.last()?.lines[0] + 8.0,
            })
        })
    }

    /// The beat under a click, to the nearest half.
    pub fn hit_test_beat(&self, system: usize, x: f64) -> Option<f64> {
        let bars = &self.systems.get(system)?.measures;
        let m = bars.iter().find(|m| x <= m.x1).or(bars.last())?;
        Some(round_to(interpolate(&m.anchors, 1, x), 2.0).min(self.total).max(0.0))
    }
}

/// The opening words of a verse, for the buttons that pick one.
pub fn format_verse_preview(verse: &Verse, max_words: usize) -> String {
    let (mut out, mut words, mut joined) = (String::new(), 0, false);
    for (i, s) in verse.syllables.iter().enumerate() {
        if !joined {
            if words >= max_words {
                return out + "…";
            }
            if i > 0 {
                out.push(' ');
            }
        }
        out.push_str(&s.text);
        words += usize::from(!s.hyphen);
        joined = s.hyphen;
    }
    out
}

/// Rough width of a syllable at 12 px bold, so words can be spaced without a canvas.
fn word_width(text: &str) -> f64 {
    text.chars().fold(0.0, |width, c| {
        width
            + match c {
                'i' | 'j' | 'l' | 'I' | '.' | ',' | ';' | ':' | '!' | '\'' | '’' => 4.0,
                'f' | 'r' | 't' | '-' => 5.5,
                'm' | 'w' | 'M' | 'W' | '—' => 11.5,
                'A'..='Z' => 9.0,
                _ => 7.8,
            }
    })
}

/// Moves the beats of one line just far enough apart that no two syllables touch, starting from
/// even spacing. Gives each bar's anchors, or nothing when the words need more than the line has.
fn space_line(bars: &[Measure], verses: &[&Verse], squeeze: f64) -> Option<Vec<Vec<[f64; 2]>>> {
    struct Node {
        beat: f64,
        bar: usize,
        x: f64,
        max: f64,
    }
    let (first, last) = (&bars[0], &bars[bars.len() - 1]);
    let (min_x, max_x) = (first.content_x0, last.content_x1);
    let here = |beat: f64| beat >= first.start - 0.001 && beat < last.end - 0.001;
    let mut beats: Vec<f64> =
        verses.iter().flat_map(|v| &v.syllables).map(|s| s.start).filter(|&b| here(b)).collect();
    sort(&mut beats, |b| *b);
    beats.dedup();

    let mut nodes = vec![];
    for (bar, b) in bars.iter().enumerate() {
        let inside = beats.iter().copied().filter(|&x| x > b.start + 0.001 && x < b.end - 0.001);
        for beat in [b.start].into_iter().chain(inside).chain([b.end]) {
            let t = (beat - b.start) / (b.end - b.start).max(0.001);
            let x = b.content_x0 + t * (b.content_x1 - b.content_x0);
            nodes.push(Node { beat, bar, x, max: max_x });
        }
    }

    // links[j]: how far node j must stay to the right of earlier nodes.
    let mut links: Vec<Vec<(usize, f64)>> = vec![vec![]; nodes.len()];
    for j in 1..nodes.len() {
        let (n, prev) = (&nodes[j], &nodes[j - 1]);
        let gap = n.x - prev.x;
        links[j].push((j - 1, if n.bar == prev.bar { gap.min(9.0) } else { gap } * squeeze));
    }
    for verse in verses {
        let (mut from, mut half, mut gap) = (None, 0.0, 0.0);
        for s in verse.syllables.iter().filter(|s| here(s.start)) {
            let at = (0..nodes.len()).find(|&i| {
                (nodes[i].beat - s.start).abs() < 0.001 && nodes.get(i + 1).is_some_and(|n| n.bar == nodes[i].bar)
            });
            let width = word_width(&s.label()) / 2.0;
            if let (Some(from), Some(at)) = (from, at) {
                links[at].push((from, (half + gap + width) * squeeze));
            }
            (from, half, gap) = (at, width, if s.hyphen { 1.0 } else { 4.0 });
        }
        if let Some(end) = from {
            nodes[end].max = nodes[end].max.min(max_x + 20.0 - half);
        }
    }

    for j in (0..nodes.len()).rev() {
        for &(from, room) in &links[j] {
            nodes[from].max = nodes[from].max.min(nodes[j].max - room);
        }
    }
    if nodes[0].max < min_x - 0.01 {
        return None;
    }
    for (j, list) in links.iter().enumerate() {
        for &(from, room) in list {
            nodes[j].x = nodes[j].x.max(nodes[from].x + room);
        }
        nodes[j].x = nodes[j].x.min(nodes[j].max);
    }
    let anchors = |bar| nodes.iter().filter(|n| n.bar == bar).map(|n| [n.beat, n.x]).collect();
    Some((0..bars.len()).map(anchors).collect())
}

/// A bar before it has a place on the page.
#[derive(Clone, Copy)]
struct Window {
    number: usize,
    start: f64,
    end: f64,
    open: bool,
}

fn windows(score: &Score, max_beats: Option<f64>) -> Vec<Window> {
    let pickup = score.pickup.max(0.0);
    let limit = max_beats.map_or(score.total, |m| score.total.min(m));
    let mut list = vec![];
    if pickup > 0.001 && pickup.min(limit) > 0.001 {
        list.push(Window { number: 0, start: 0.0, end: pickup.min(limit), open: false });
    }
    let (mut start, mut number) = (pickup, 1);
    while start < limit - 0.001 {
        let end = score.bar_start(number).min(limit);
        list.push(Window { number, start, end, open: false });
        (start, number) = (end, number + 1);
    }
    list
}

/// Smallest gap in beats between sung syllables of a bar (one beat when it has none).
fn closest_syllables(verses: &[Verse], bar: Window) -> f64 {
    let pairs = verses.iter().flat_map(|v| v.syllables.windows(2));
    let here = pairs.filter(|p| p[0].start >= bar.start - 0.001 && p[0].start < bar.end - 0.001);
    here.fold(1.0, |gap: f64, p| gap.min(p[1].start - p[0].start)).max(0.25)
}

/// Splits the bars into lines of the page.
fn break_lines(score: &Score, verses: &[Verse], bars: &[Window], options: &Options) -> Vec<Vec<Window>> {
    if options.thumbnail || bars.is_empty() {
        return if bars.is_empty() { vec![] } else { vec![bars.to_vec()] };
    }
    let width = options.width;
    let mut lines: Vec<Vec<Window>> = vec![];
    if !score.bar_starts.is_empty() {
        // Uneven bars: add bars to a line while its closest syllables keep room to be read.
        let mut room = 0.0;
        for &m in bars {
            let need = (m.end - m.start) / closest_syllables(verses, m);
            match lines.last_mut() {
                Some(line) if (room + need) * 38.0 <= width => {
                    line.push(m);
                    room += need;
                }
                _ => {
                    lines.push(vec![m]);
                    room = need;
                }
            }
        }
        return lines;
    }
    let target = match (score.bar.max(1) <= 3, width >= 560.0) {
        (true, true) => 4,
        (false, true) => 3,
        _ => 2,
    };
    let pickup = usize::from(bars[0].number == 0);
    let full = bars.len() - pickup;
    if full <= target {
        return vec![bars.to_vec()];
    }
    // Spread the full bars evenly, so the ending is not crammed; the pickup rides with the first line.
    let count = if target == 2 { full / 2 } else { full.div_ceil(target) }.max(1);
    let (base, extra) = (full / count, full % count);
    let mut at = 0;
    for s in 0..count {
        let more = if pickup == 1 && count >= 2 { s >= 1 && s <= extra } else { s < extra };
        let next = at + base + usize::from(more);
        let from = if s == 0 { 0 } else { pickup + at };
        let line = &bars[from..pickup + next];
        if !line.is_empty() {
            lines.push(line.to_vec());
        }
        at = next;
    }
    lines
}

/// A chant sings a whole line of a psalm in one bar. Where that is too long for a line of the page,
/// it breaks between two words, near the middle.
fn break_bar(score: &Score, verses: &[Verse], bar: Window) -> Option<[Window; 2]> {
    if score.bar_starts.is_empty() {
        return None;
    }
    let middle = (bar.start + bar.end) * 0.5;
    let words = verses.first()?.syllables.windows(2).filter(|p| !p[0].hyphen).map(|p| p[1].start);
    let inside = words.filter(|&b| b > bar.start + 0.5 && b < bar.end - 0.5);
    let at = inside.min_by(|a, b| (a - middle).abs().total_cmp(&(b - middle).abs()))?;
    Some([Window { end: at, open: true, ..bar }, Window { start: at, ..bar }])
}

const PAIRS: [(Part, Part); 2] = [(Part::Soprano, Part::Alto), (Part::Tenor, Part::Bass)];

/// Everything the lines of one sheet have in common.
struct Press<'a> {
    score: &'a Score,
    lines: &'a Lines,
    options: Options,
    grand: bool,
    key: KeySignature,
    gap: f64,
    /// Stem length in staff steps.
    stem: f64,
    /// Every verse, in order, as the singer's voice sings it; none on a thumbnail.
    sung: &'a [Verse],
    verses: Vec<&'a Verse>,
    /// The verses whose words are printed.
    printed: Vec<&'a Verse>,
    active: i32,
    /// The voices drawn, and whether each shares its line with its partner all the way through.
    voices: Vec<(Part, bool)>,
    last_number: usize,
}

impl Press<'_> {
    fn notes_in(&self, part: Part, start: f64, end: f64) -> impl Iterator<Item = &Note> {
        self.lines[part as usize].iter().filter(move |n| n.start >= start - 0.001 && n.start < end - 0.001)
    }

    /// How a note is written, looking at where its voice goes next.
    fn spelled(&self, part: Part, n: &Note) -> (i32, i32) {
        let line = &self.lines[part as usize];
        let later = &line[line.partition_point(|x| x.start <= n.start)..];
        let next = later.iter().find(|x| x.midi != n.midi);
        spell(n.midi, &self.key, next.is_some_and(|x| x.midi == n.midi + 1))
    }

    /// How far apart the two staves must be for this line's notes, and how far the bass hangs below.
    fn clearance(&self, start: f64, end: f64) -> (f64, f64) {
        let gap = self.gap;
        // `(beat, step)` of the ink that reaches furthest towards the other staff.
        let ink = |part: Part, stems: bool, sign: f64| {
            self.notes_in(part, start, end).map(move |n| {
                let stemmed = stems && rhythm(n.len, self.score.beat_unit).0 != Rhythm::Whole;
                let extent = if stemmed { self.stem } else { 1.1 };
                (n.start, self.spelled(part, n).0 as f64 + sign * extent)
            })
        };
        let drop = |step: f64| ((37.0 - step) * gap).max(0.0);
        let rise = |step: f64| ((step - 33.0) * gap).max(0.0);
        let lower: Vec<_> = ink(Part::Tenor, true, 1.0).chain(ink(Part::Bass, false, 1.0)).collect();
        let mut needed = gap * 9.0;
        for (beat, step) in ink(Part::Soprano, false, -1.0).chain(ink(Part::Alto, true, -1.0)) {
            needed = needed.max(drop(step) + 6.0);
            for l in lower.iter().filter(|l| (beat - l.0).abs() <= 0.75) {
                needed = needed.max(drop(step) + rise(l.1) + 6.0);
            }
        }
        for l in &lower {
            needed = needed.max(rise(l.1) + 6.0);
        }
        let lowest = self.notes_in(Part::Bass, start, end).fold(25.0, |low: f64, n| {
            let whole = rhythm(n.len, self.score.beat_unit).0 == Rhythm::Whole;
            low.min(self.spelled(Part::Bass, n).0 as f64 - if whole { 1.2 } else { self.stem })
        });
        (needed.min(gap * 13.8).max(gap * 9.0), ((25.0 - lowest) * gap).max(0.0))
    }

    fn set_stem(&self, note: &mut SheetNote, up: bool) {
        note.stem_up = up;
        if note.rhythm == Rhythm::Whole {
            return;
        }
        let reach = self.gap * if self.options.thumbnail { 1.12 } else { 1.18 } - 0.6;
        let side = if up { 1.0 } else { -1.0 };
        note.stem_x = note.x + side * reach;
        note.stem_y = note.y - side * self.gap * self.stem;
    }

    /// Where a voice is silent within a bar: `(start, length)`.
    fn gaps(&self, part: Part, start: f64, end: f64) -> Vec<(f64, f64)> {
        let (mut out, mut cursor) = (vec![], start);
        for (from, to) in self.notes_in(part, start, end).map(|n| (n.start, n.end())).chain([(end, end)]) {
            if from - cursor >= 0.45 {
                out.push((cursor, from - cursor));
            }
            cursor = cursor.max(to);
        }
        out
    }

    /// The gaps of one voice, cut where the other voice of its staff starts or stops: `(start, length, both silent)`.
    fn silences(&self, part: Part, partner: Option<Part>, start: f64, end: f64) -> Vec<(f64, f64, bool)> {
        let other = partner.map_or(vec![(start, end - start)], |p| self.gaps(p, start, end));
        let mut out = vec![];
        for (from, len) in self.gaps(part, start, end) {
            let (mut at, stop) = (from, from + len);
            for &(a, n) in other.iter().filter(|o| o.0 < stop - 0.01 && o.0 + o.1 > from + 0.01) {
                let (a, b) = (a.max(from), (a + n).min(stop));
                out.extend([(at, a - at, false), (a, b - a, true)]);
                at = b;
            }
            out.push((at, stop - at, false));
        }
        out.retain(|s| s.1 >= 0.45);
        out
    }

    /// One voice's notes on a placed line, and its rests.
    fn voice(&self, sys: &mut System, part: Part, shared: bool, outside: f64) {
        let spec = clef_for_part(part, self.grand);
        let staff = sys.staves[spec.staff];
        let y_of = |step: i32| staff.lines[0] - (step - staff.bottom_step) as f64 * self.gap;
        let partner = PAIRS.iter().find_map(|&(u, l)| if u == part { Some(l) } else { (l == part).then_some(u) });
        let partner = partner.filter(|_| self.grand && !shared);
        for mi in 0..sys.measures.len() {
            let m = &sys.measures[mi];
            let (start, end, m_number) = (m.start, m.end, m.number);
            let middle = (m.content_x0 + m.content_x1) * 0.5;
            let notes: Vec<&Note> = self.notes_in(part, start, end).collect();
            if !self.options.thumbnail {
                let upper = matches!(part, Part::Soprano | Part::Tenor);
                for (from, len, both) in self.silences(part, partner, start, end) {
                    // Both voices of a staff share a rest in the middle.
                    if both && partner.is_some() && !upper {
                        continue;
                    }
                    // One alone rests clear of the other's notes.
                    let theirs = partner.filter(|_| !both).map(|p| self.notes_in(p, start, end)).into_iter().flatten();
                    let theirs = theirs.filter(|n| n.start < from + len - 0.01 && n.end() > from + 0.01);
                    let near = theirs.map(|n| y_of(self.spelled(partner.unwrap_or(part), n).0 + spec.shift));
                    let level: f64 = if both {
                        0.0
                    } else if upper {
                        near.fold(-1.0, |l: f64, y| l.min(((y - staff.lines[2]) / self.gap).floor() - 2.0))
                    } else {
                        near.fold(1.0, |l: f64, y| l.max(((y - staff.lines[2]) / self.gap).ceil() + 2.0))
                    };
                    let y = staff.lines[2] + level * self.gap;
                    if len >= end - start - 0.01 && m_number > 0 {
                        sys.rests.push(Rest { rhythm: Rhythm::Whole, x: middle, y: y - self.gap });
                        continue;
                    }
                    let (mut at, stop) = (from, from + len);
                    while stop - at >= 0.45 {
                        let mut size = 4.0;
                        let on_beat = |size: f64| ((at - start) / size).fract().min(1.0 - ((at - start) / size).fract()) < 0.02;
                        while size > 0.5 && (size > stop - at + 0.05 || !on_beat(size)) {
                            size *= 0.5;
                        }
                        let kind = rhythm(size, self.score.beat_unit).0.min(Rhythm::Eighth);
                        // The tall ones need more room.
                        let y = y + if kind > Rhythm::Half { level.clamp(-1.0, 1.0) * self.gap } else { 0.0 };
                        sys.rests.push(Rest { rhythm: kind, x: sys.beat_to_x(at, outside), y });
                        at += size;
                    }
                }
            }
            for n in notes {
                let (natural, alter) = self.spelled(part, n);
                let step = natural + spec.shift;
                // An accidental holds for the rest of its bar, for both voices of the staff.
                let (mut since, mut current) = (-1.0, self.key.alterations[step.rem_euclid(7) as usize]);
                for voice in [Some(part), partner].into_iter().flatten() {
                    for x in self.notes_in(voice, start, n.start) {
                        let (at, held) = self.spelled(voice, x);
                        if at == natural && x.start >= since {
                            (since, current) = (x.start, held);
                        }
                    }
                }
                let accidental = (alter != current).then(|| match alter {
                    1 => Accidental::Sharp,
                    -1 => Accidental::Flat,
                    _ => Accidental::Natural,
                });
                let (kind, dotted) = rhythm(n.len, self.score.beat_unit);
                let (x, y) = (sys.beat_to_x(n.start, outside), y_of(step));
                let bottom = staff.bottom_step;
                let ledgers: Vec<i32> = if step <= bottom - 2 {
                    (step..=bottom - 2).rev().filter(|s| (bottom - s) % 2 == 0).collect()
                } else {
                    (bottom + 10..=step).step_by(2).collect()
                };
                let mut note = SheetNote {
                    part,
                    mine: part == self.options.part,
                    start: n.start,
                    end: n.end(),
                    midi: n.midi,
                    step,
                    articulated: n.articulated,
                    accidental,
                    rhythm: kind,
                    dotted,
                    stem_up: false,
                    x,
                    y,
                    stem_x: x,
                    stem_y: y,
                    beamed: false,
                    ledger_ys: ledgers.into_iter().map(y_of).collect(),
                    shares_head: false,
                };
                // Paired voices stem away from each other; a voice alone stems towards the middle.
                let up = if self.grand && !shared {
                    matches!(part, Part::Soprano | Part::Tenor)
                } else {
                    step < bottom + 4
                };
                self.set_stem(&mut note, up);
                sys.notes.push(note);
            }
        }
    }

    /// Two voices on one pitch share a notehead; otherwise unisons and 2nds sit side by side, the
    /// lower voice to the right.
    fn share_heads(&self, notes: &mut [SheetNote], voices: &[(Part, Range<usize>)]) {
        let head = |r: Rhythm| r.min(Rhythm::Quarter);
        let of = |part| voices.iter().find(|v| v.0 == part).map_or(0..0, |v| v.1.clone());
        for (upper, lower) in PAIRS {
            for u in of(upper) {
                for l in of(lower) {
                    let (a, b) = (&notes[u], &notes[l]);
                    if (a.start - b.start).abs() >= 0.01 || (a.step - b.step).abs() > 1 {
                        continue;
                    }
                    if a.midi == b.midi && a.dotted == b.dotted && head(a.rhythm) == head(b.rhythm) {
                        let silent = if b.mine { u } else { l };
                        notes[silent].shares_head = true;
                    } else {
                        notes[l].x += self.gap * 1.9;
                        notes[l].stem_x += self.gap * 1.9;
                    }
                }
            }
        }
    }

    /// Joins the flags of notes that fall within one beat of a bar.
    fn beam(&self, sys: &mut System, part: Part, notes: Range<usize>) {
        let notes = &mut sys.notes[notes];
        for m in &sys.measures {
            let group = |n: &SheetNote| (n.start - m.start + 0.0001).floor();
            let mut i = 0;
            while i < notes.len() {
                let first = &notes[i];
                if first.start < m.start - 0.001 || first.start >= m.end - 0.001 || first.rhythm.flags() == 0 {
                    i += 1;
                    continue;
                }
                let mut j = i + 1;
                while j < notes.len() {
                    let n = &notes[j];
                    if n.start >= m.end - 0.001
                        || n.rhythm.flags() == 0
                        || group(n) != group(first)
                        || (n.start - notes[j - 1].end).abs() > 0.05
                    {
                        break;
                    }
                    j += 1;
                }
                let run = &mut notes[i..j];
                i = j;
                if run.len() < 2 {
                    continue;
                }
                // One beam, one direction: the note furthest from the middle line decides.
                if run.iter().any(|n| n.stem_up != run[0].stem_up) {
                    let middle = clef_for_part(part, self.grand).bottom_step + 4;
                    let reach = run.iter().map(|n| (n.step - middle).abs()).max();
                    let up = run.iter().any(|n| Some(middle - n.step) == reach);
                    run.iter_mut().for_each(|n| self.set_stem(n, up));
                }
                let stem = self.gap * self.stem;
                let end_of = |n: &SheetNote| if n.stem_up { n.y - stem } else { n.y + stem };
                let (first, last) = (&run[0], &run[run.len() - 1]);
                let (mut y1, mut y2) = (end_of(first), end_of(last));
                // Keep the slope gentle.
                if (y2 - y1).abs() > 10.0 {
                    let mid = (y1 + y2) * 0.5;
                    let half = if y2 > y1 { 5.0 } else { -5.0 };
                    (y1, y2) = (mid - half, mid + half);
                }
                let (x1, x2) = (first.stem_x, last.stem_x);
                let span = (x2 - x1).max(1.0);
                // Push the beam clear of the noteheads in between.
                let mut shift: f64 = 0.0;
                for n in run.iter() {
                    let on = y1 + (n.stem_x - x1) / span * (y2 - y1);
                    let clear = self.gap * 4.8;
                    if n.stem_up && on > n.y - clear {
                        shift = shift.min(n.y - clear - on);
                    } else if !n.stem_up && on < n.y + clear {
                        shift = shift.max(n.y + clear - on);
                    }
                }
                y1 += shift;
                y2 += shift;
                for n in run.iter_mut() {
                    n.stem_y = y1 + (n.stem_x - x1) / span * (y2 - y1);
                    n.beamed = true;
                }
                let on = |x: f64| y1 + (x - x1) / span * (y2 - y1);
                let mut push = |x1: f64, x2: f64, second| {
                    let (mine, stem_up) = (part == self.options.part, run[0].stem_up);
                    sys.beams.push(Beam { part, mine, x1, y1: on(x1), x2, y2: on(x2), second, stem_up });
                };
                push(x1, x2, false);
                let mut k = 0;
                while k < run.len() {
                    let short = run[k..].iter().take_while(|n| n.rhythm.flags() == 2).count();
                    let x = run[k].stem_x;
                    match short {
                        0 => {}
                        // Alone it gets a stub towards the note it completes.
                        1 if k > 0 => push(x - ((x - run[k - 1].stem_x) * 0.5).min(self.gap * 1.3), x, true),
                        1 => push(x, x + ((run[k + 1].stem_x - x) * 0.5).min(self.gap * 1.3), true),
                        _ => push(x, run[k + short - 1].stem_x, true),
                    }
                    k += short.max(1);
                }
            }
        }
    }

    /// A repeated pitch that is not struck again is tied to the one before.
    fn tie(sys: &mut System, notes: Range<usize>) {
        for pair in sys.notes[notes].windows(2) {
            let (a, b) = (&pair[0], &pair[1]);
            if b.articulated || a.midi != b.midi || (b.start - a.end).abs() > 0.05 {
                continue;
            }
            let bend = if a.stem_up { 5.0 } else { -5.0 };
            sys.ties.push(Tie {
                part: a.part,
                mine: a.mine,
                x1: a.x + 4.0,
                y1: a.y + bend,
                x2: b.x - 4.0,
                y2: b.y + bend,
                above: !a.stem_up,
            });
        }
    }

    /// The words, stacked by verse under the lowest staff.
    fn words(&self, sys: &mut System, base_y: f64, outside: f64) {
        let (start, end) = (sys.start, sys.end);
        let mut number_x = outside - 4.0;
        for (i, verse) in self.printed.iter().enumerate() {
            let y = base_y + i as f64 * 13.5;
            let active = verse.number == self.active;
            let lyric = |text, is_number, start, end, x| Lyric {
                text,
                verse: verse.number,
                active,
                is_number,
                start,
                end,
                x,
                y,
            };
            let before = sys.lyrics.len();
            for (si, s) in verse.syllables.iter().enumerate() {
                if s.start < start - 0.001 || s.start >= end - 0.001 {
                    continue;
                }
                let next = verse.syllables.get(si + 1).map_or(self.score.total, |n| n.start);
                let text = s.label();
                let x = sys.beat_to_x(s.start, outside);
                number_x = number_x.min(x - word_width(&text) / 2.0 - 5.0);
                sys.lyrics.push(lyric(text, false, s.start, end.min(next), x));
            }
            if self.printed.len() > 1 && sys.lyrics.len() > before {
                sys.lyrics.push(lyric(format!("{}.", verse.number), true, start, end, 0.0));
            }
        }
        let x = (sys.left_x + 12.0).max(number_x);
        sys.lyrics.iter_mut().filter(|l| l.is_number).for_each(|l| l.x = x);
    }

    /// One line of the page at height `y`, or nothing when its words do not fit and it must be split.
    fn system(&self, bars: &[Window], first_line: bool, y: f64) -> Option<System> {
        let Options { thumbnail, width, repeat_end, .. } = self.options;
        let gap = self.gap;
        let staff_height = gap * 8.0;
        let show_time = first_line && self.score.bar_starts.is_empty();
        let left_x = if self.grand { 20.0 } else if thumbnail { 8.0 } else { 14.0 };
        let right_x = width - if thumbnail { 8.0 } else { 14.0 };
        let clef_x = left_x + if thumbnail { 4.0 } else { 8.0 };
        let key_x = clef_x + if thumbnail { 20.0 } else { 26.0 };
        let signs = self.key.fifths.abs() as f64;
        let key_width = signs * if thumbnail { 6.5 } else { 8.5 };
        let time_x = key_x + key_width + if signs > 0.0 { 6.0 } else { 2.0 };
        let content_x = if show_time {
            time_x + if thumbnail { 18.0 } else { 22.0 }
        } else {
            key_x + key_width + 10.0
        };
        let (start, end) = (bars[0].start, bars[bars.len() - 1].end);
        let (apart, bass_drop) = if self.grand { self.clearance(start, end) } else { (gap * 9.0, 0.0) };

        let words = self.printed.len();
        let lyric_offset = if words > 0 { round(bass_drop + 7.0).clamp(14.0, 28.0) } else { 10.0 };
        let lyric_space = if words > 0 {
            lyric_offset + (words - 1) as f64 * 13.5 + 7.0
        } else if thumbnail {
            10.0
        } else {
            round(bass_drop + 6.0).max(10.0)
        };
        let upper_y = y + if thumbnail { 14.0 } else { 16.0 } + staff_height;
        let staff = |spec: ClefSpec, bottom: f64| Staff {
            clef: spec.clef,
            bottom_step: spec.bottom_step,
            lines: std::array::from_fn(|i| bottom - (2 * i) as f64 * gap),
        };
        let staves = if self.grand {
            let lower_y = upper_y + apart + staff_height;
            vec![
                staff(clef_for_part(Part::Soprano, true), upper_y),
                staff(clef_for_part(Part::Bass, true), lower_y),
            ]
        } else {
            vec![staff(clef_for_part(self.options.part, false), upper_y)]
        };
        let lowest_y = staves[staves.len() - 1].lines[0];

        // Bar widths follow their length, with breathing room for a pickup.
        let weight = |m: &Window| (m.end - m.start).max(if m.number == 0 { 1.35 } else { 0.5 });
        let room = (right_x - content_x).max(80.0);
        let total: f64 = bars.iter().map(weight).sum();
        let mut x = content_x;
        let mut measures: Vec<Measure> = bars
            .iter()
            .enumerate()
            .map(|(i, m)| {
                let x0 = x;
                let x1 = if i + 1 == bars.len() { right_x } else { x0 + weight(m) / total * room };
                x = x1;
                let left = if i > 0 { 14.0 } else if words > 1 { 18.0 } else { 12.0 };
                let last = !thumbnail && m.number == self.last_number && !m.open;
                let right = if !last { 10.0 } else if repeat_end { 18.0 } else { 12.0 };
                Measure {
                    number: m.number,
                    start: m.start,
                    end: m.end,
                    x0,
                    content_x0: x0 + left,
                    content_x1: (x1 - right).max(x0 + left + 8.0),
                    x1,
                    anchors: vec![],
                    is_final: last && !repeat_end,
                    repeat_end: last && repeat_end,
                    open: m.open,
                }
            })
            .collect();

        // Every verse shapes the spacing, even when one is shown, so the page holds still between verses.
        let mut spacing = space_line(&measures, &self.verses, 1.0);
        if spacing.is_none() && (bars.len() > 1 || break_bar(self.score, self.sung, bars[0]).is_some()) {
            return None;
        }
        let mut squeeze = 0.92;
        let spacing = loop {
            if let Some(s) = spacing {
                break s;
            }
            spacing = space_line(&measures, &self.verses, squeeze);
            squeeze *= 0.92;
        };
        for (i, anchors) in spacing.into_iter().enumerate() {
            let (x0, x1) = (anchors[0][1], anchors[anchors.len() - 1][1]);
            // The barline moves with the first beat after it.
            if i > 0 {
                let moved = x0 - measures[i].content_x0;
                measures[i].x0 += moved;
                measures[i - 1].x1 = measures[i].x0;
            }
            let m = &mut measures[i];
            (m.content_x0, m.content_x1, m.anchors) = (x0, x1, anchors);
        }

        let mut sys = System {
            y,
            height: lowest_y - y + lyric_space,
            start,
            end,
            left_x,
            right_x,
            clef_x,
            key_x,
            time_x,
            show_time,
            measures,
            staves,
            notes: vec![],
            rests: vec![],
            beams: vec![],
            ties: vec![],
            lyrics: vec![],
            labels: vec![],
        };
        let mut voices = vec![];
        for &(part, shared) in &self.voices {
            let from = sys.notes.len();
            self.voice(&mut sys, part, shared, content_x);
            voices.push((part, from..sys.notes.len()));
        }
        // Heads move before beams and ties, which follow the notes.
        if self.grand {
            self.share_heads(&mut sys.notes, &voices);
        }
        for (part, notes) in voices {
            self.beam(&mut sys, part, notes.clone());
            Self::tie(&mut sys, notes);
        }
        if words > 0 {
            self.words(&mut sys, lowest_y + lyric_offset, content_x);
        }
        if !thumbnail {
            let section = |i: usize| self.score.phrases[i].section.as_deref().map(str::trim);
            for (i, p) in self.score.phrases.iter().enumerate() {
                if p.start < start - 0.001 || p.start >= end - 0.001 {
                    continue;
                }
                // Name a section where it starts, not on every phrase inside it.
                let Some(name) = section(i).filter(|n| !n.is_empty()) else { continue };
                if i == 0 || section(i - 1) != Some(name) {
                    let x = sys.beat_to_x(p.start, content_x);
                    sys.labels.push(Label { text: name.into(), x, y: y + 7.0 });
                }
            }
        }
        Some(sys)
    }
}

pub fn engrave(score: &Score, options: &Options) -> Sheet {
    let Options { thumbnail, part: mine, width, .. } = *options;
    let grand = !thumbnail && options.grand;
    let lines = score.lines_for(options.verse.or(score.verses.first().map(|v| v.number)).unwrap_or(-1));

    let mut sung: Vec<Verse> = vec![];
    if !thumbnail && score.lyrics {
        sung.extend(score.verses.iter().map(|v| v.sung_by(mine)));
        sort(&mut sung, |v| v.number as f64);
    }
    let verses: Vec<&Verse> = sung.iter().collect();
    let wanted = options.verse.unwrap_or(1);
    let active = verses.iter().find(|v| v.number == wanted).or(verses.first()).copied();
    let printed = match active {
        Some(v) if options.verse_only => vec![v],
        _ => verses.clone(),
    };

    // Two voices in unison all the way through share one line, the singer's own if it is one of them.
    let voices = if grand {
        let same = |a: &[Note], b: &[Note]| {
            let eq = |(a, b): (&Note, &Note)| a.midi == b.midi && a.start == b.start && a.len == b.len;
            a.len() == b.len() && a.iter().zip(b).all(eq)
        };
        let pair = |(upper, lower): (Part, Part)| {
            if same(&lines[upper as usize], &lines[lower as usize]) {
                vec![(if lower == mine { lower } else { upper }, true)]
            } else {
                vec![(upper, false), (lower, false)]
            }
        };
        PAIRS.into_iter().flat_map(pair).collect()
    } else {
        vec![(mine, false)]
    };

    let mut bars = windows(score, options.max_beats);
    if thumbnail {
        bars.truncate(if bars.first().is_some_and(|b| b.number == 0) { 3 } else { 2 });
    }
    let press = Press {
        score,
        lines,
        options: *options,
        grand,
        key: resolve_key_signature(score.key, &score.mode),
        gap: if thumbnail { 3.5 } else { 4.2 },
        stem: if thumbnail { 5.6 } else if grand { 5.2 } else { 6.4 },
        sung: &sung,
        verses,
        printed,
        active: active.map_or(1, |v| v.number),
        voices,
        last_number: bars.last().map_or(0, |b| b.number),
    };

    let mut groups = break_lines(score, &sung, &bars, options);
    let mut systems: Vec<System> = vec![];
    let mut y = if thumbnail { 18.0 } else { 12.0 };
    let spacing = if thumbnail { 10.0 } else { 12.0 };
    while let Some(group) = groups.get(systems.len()) {
        match press.system(group, systems.is_empty(), y) {
            Some(sys) => {
                y += sys.height + spacing;
                systems.push(sys);
            }
            None => {
                let rest = if let [bar] = group[..] {
                    let Some([head, tail]) = break_bar(score, &sung, bar) else { break };
                    groups[systems.len()] = vec![head];
                    vec![tail]
                } else {
                    let half = group.len().div_ceil(2);
                    groups[systems.len()].split_off(half)
                };
                groups.insert(systems.len() + 1, rest);
            }
        }
    }
    let used = y - if systems.is_empty() { 0.0 } else { spacing };
    Sheet {
        width,
        height: (used + 12.0).max(if thumbnail { 76.0 } else { 160.0 }),
        grand,
        key: press.key,
        bar: score.bar.max(1),
        beat_unit: score.beat_unit,
        gap: press.gap,
        systems,
        total: score.total,
    }
}

/// `["engrave", options, probes]`: the sheet in the TypeScript's shape, and what it says at the probes.
#[cfg(feature = "oracle")]
pub fn oracle(score: &Score, call: &crate::json::Json) -> crate::json::Json {
    use crate::json::{Json, NULL};
    let arg = |i: usize| call.arr().get(i).unwrap_or(&NULL);
    let (o, probes) = (arg(1), arg(2));
    if let Some(tonic) = o.get("tonic").int() {
        let k = resolve_key_signature(tonic, o.get("mode").str().unwrap());
        return key_json(&k);
    }
    let part = |v: &Json| Part::from_name(v.str().unwrap()).unwrap();
    if *o.get("clefOf") != Json::Null {
        let c = clef_for_part(part(o.get("clefOf")), o.get("layout").str() == Some("grand"));
        return obj! {
            "clef": clef_name(c.clef), "staff": c.staff, "bottomStep": c.bottom_step,
            "octaveShiftLetters": c.shift,
        };
    }
    if let Some(words) = o.get("preview").int() {
        let max = words as usize;
        return score.verses.iter().map(|v| format_verse_preview(v, max)).collect::<Vec<_>>().into();
    }
    let flag = |k: &str| o.get(k).bool().unwrap_or(false);
    let sheet = engrave(
        score,
        &Options {
            thumbnail: o.get("mode").str() == Some("thumbnail"),
            part: part(o.get("myPart")),
            grand: o.get("layout").str() != Some("part"),
            verse: o.get("activeVerseNumber").int(),
            verse_only: flag("activeVerseOnly"),
            max_beats: o.get("maxBeats").num(),
            width: o.get("systemWidth").num().unwrap(),
            repeat_end: flag("repeatEnd"),
        },
    );
    let list = |k: &str| probes.get(k).arr().iter();
    let positions: Vec<Json> = list("beats")
        .map(|b| match sheet.beat_to_position(b.num().unwrap()) {
            Some(p) => obj! { "systemIndex": p.system, "x": p.x, "topY": p.top, "bottomY": p.bottom },
            None => Json::Null,
        })
        .collect();
    // [system, x]
    let hits: Vec<Option<f64>> = list("hits")
        .map(|h| sheet.hit_test_beat(h.arr()[0].num().unwrap() as usize, h.arr()[1].num().unwrap()))
        .collect();
    // [system, x, y]; the answer is the lyric's place in its system.
    let words: Vec<Option<usize>> = list("points")
        .map(|p| {
            let at = |i: usize| p.arr()[i].num().unwrap();
            let sys = sheet.systems.get(at(0) as usize)?;
            let found = sys.lyric_at(at(1), at(2))?;
            sys.lyrics.iter().position(|l| std::ptr::eq(l, found))
        })
        .collect();
    obj! { "sheet": sheet_json(&sheet), "positions": positions, "hits": hits, "words": words }
}

#[cfg(feature = "oracle")]
fn clef_name(c: Clef) -> &'static str {
    ["treble", "treble8", "bass"][c as usize]
}

#[cfg(feature = "oracle")]
fn key_json(k: &KeySignature) -> crate::json::Json {
    obj! {
        "fifths": k.fifths,
        "symbol": if k.fifths > 0 { "sharp" } else if k.fifths < 0 { "flat" } else { "none" },
        "letterAlterations": k.alterations.to_vec(),
        "trebleSteps": k.treble_steps.to_vec(),
        "bassSteps": k.bass_steps.to_vec(),
    }
}

#[cfg(feature = "oracle")]
fn sheet_json(sheet: &Sheet) -> crate::json::Json {
    use crate::json::Json;
    fn each<T>(items: &[T], f: impl Fn(&T) -> Json) -> Json {
        Json::Arr(items.iter().map(f).collect())
    }
    let name = |r: Rhythm| ["whole", "half", "quarter", "eighth", "sixteenth"][r as usize];
    let system = |s: &System| {
        obj! {
            "y": s.y, "height": s.height, "startBeat": s.start, "endBeat": s.end,
            "leftX": s.left_x, "rightX": s.right_x, "clefX": s.clef_x, "keySigX": s.key_x,
            "timeSigX": s.time_x, "showTimeSig": s.show_time,
            "measures": each(&s.measures, |m| obj! {
                "measureNumber": m.number, "isPickup": m.number == 0, "startBeat": m.start, "endBeat": m.end,
                "x0": m.x0, "contentX0": m.content_x0, "contentX1": m.content_x1, "x1": m.x1,
                "anchors": each(&m.anchors, |a| obj! { "beat": a[0], "x": a[1] }),
                "isFinal": m.is_final, "isRepeatEnd": m.repeat_end, "open": m.open,
            }),
            "staves": each(&s.staves, |t| obj! {
                "clef": clef_name(t.clef), "bottomStep": t.bottom_step, "bottomY": t.lines[0],
                "lineYs": t.lines.to_vec(),
            }),
            "notes": each(&s.notes, |n| obj! {
                "part": n.part.name(), "isMyPart": n.mine, "startBeat": n.start, "endBeat": n.end,
                "accidental": n.accidental.map(|a| ["sharp", "flat", "natural"][a as usize]),
                "rhythm": name(n.rhythm), "dotted": n.dotted, "stemUp": n.stem_up, "x": n.x, "y": n.y,
                "stemX": n.stem_x, "stemY2": n.stem_y, "beamed": n.beamed,
                "flagCount": n.rhythm.flags() as usize, "ledgerYs": n.ledger_ys.clone(),
                "sharesHead": n.shares_head,
            }),
            "rests": each(&s.rests, |r| obj! { "rhythm": name(r.rhythm), "x": r.x, "y": r.y }),
            "beams": each(&s.beams, |b| obj! {
                "part": b.part.name(), "isMyPart": b.mine, "x1": b.x1, "y1": b.y1, "x2": b.x2, "y2": b.y2,
                "second": b.second,
            }),
            "ties": each(&s.ties, |t| obj! {
                "part": t.part.name(), "isMyPart": t.mine, "x1": t.x1, "y1": t.y1, "x2": t.x2, "y2": t.y2,
                "above": t.above,
            }),
            "lyrics": each(&s.lyrics, |l| obj! {
                "text": l.text.clone(), "verseNumber": l.verse, "isActiveVerse": l.active,
                "isVerseNumber": l.is_number, "startBeat": l.start, "endBeat": l.end, "x": l.x, "y": l.y,
            }),
            "phraseLabels": each(&s.labels, |l| obj! { "label": l.text.clone(), "x": l.x, "y": l.y }),
        }
    };
    obj! {
        "width": sheet.width, "height": sheet.height, "layout": if sheet.grand { "grand" } else { "part" },
        "keySig": key_json(&sheet.key), "beatsPerMeasure": sheet.bar, "beatUnit": sheet.beat_unit,
        "stepGap": sheet.gap, "systems": each(&sheet.systems, system),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notes_out_of_the_key_are_written_as_hymnals_print_them() {
        let f_major = resolve_key_signature(5, "major");
        assert_eq!(spell(61, &f_major, true), (35, 1)); // C sharp
        assert_eq!(spell(63, &f_major, false), (37, -1)); // E flat
        assert_eq!(spell(68, &f_major, true), (39, 1)); // G sharp, on its way to A
        assert_eq!(spell(68, &f_major, false), (40, -1)); // A flat
        assert_eq!(spell(58, &resolve_key_signature(7, "major"), false), (34, -1)); // B flat in G
        assert_eq!(spell(66, &resolve_key_signature(10, "major"), true), (38, 1)); // F sharp in B flat
    }
}
