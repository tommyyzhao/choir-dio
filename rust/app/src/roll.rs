//! Draws the pitch view: the score runs under a fixed line, and what was sung lies on top of it.
//!
//! Three canvases lie over each other. The strip holds the score, somewhat wider than the screen, and
//! the ink holds what was sung. Both are in one box that the browser scrolls on its own, so most
//! frames of a playing song draw nothing. The stage stands still and holds the line and its labels.
//! The marker of the live voice is an element above them.
use crate::small::sort;
use crate::paint::*;
use crate::score::*;
use crate::theme::{theme, tint, Theme};
use crate::timeline::{amen_start, Loop};
use crate::voice::{Frame, Zone};
use std::collections::VecDeque;
use std::mem::take;

/// Where the line stands, as a share of the width. The marker's `left` is the same.
pub const NOW_LINE: f64 = 0.28;
/// Pitch readers slip an octave for a moment, so an octave has to last this long to be shown.
const OCTAVE_SETTLE_SEC: f64 = 0.25;
const RAIL: f64 = 44.0;
const TOP: f64 = 24.0;
const TRACE_READINGS: usize = 2048;
const MAX_TRACE_GAP: f64 = 0.35;
const SNAP_BEATS: f64 = 0.45;
const DRAG_PX: f64 = 4.0;
/// A note lights up a breath early, so the entrance is no surprise.
const LEAD_IN: f64 = 0.35;
/// Two beats closer than this are the same beat.
const EPS: f64 = 1e-4;

macro_rules! font {
    ($size:literal) => {
        concat!($size, " -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif")
    };
}
const SMALL: &str = font!("500 10px");
const MARK: &str = font!("600 11px");
const WORD: &str = font!("500 16px");
const WORD_NOW: &str = font!("700 17px");
const COUNT: &str = font!("700 28px");

/// What the view shows. Drawing starts over only when something here changes, apart from `beat`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct State {
    pub beat: f64,
    pub part: Part,
    /// Room for all four voices instead of the singer's own.
    pub wide: bool,
    pub verse: i32,
    pub phrase: i32,
    pub range: Option<Loop>,
    pub repeat: bool,
    /// Beats left of the count-in.
    pub count: f64,
    /// Also true while counting in.
    pub playing: bool,
    pub dark: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Layer {
    Stage,
    Strip,
    Ink,
}

/// Everything that is not drawing. The host carries these out in order, before the drawing lists.
/// "The box" is the parent element of strip and ink. Nothing has to be reported back.
#[derive(Clone, Debug, PartialEq)]
pub enum Order {
    /// Pixels of a canvas (this also clears it), and its CSS width unless that is always 100%.
    Size {
        layer: Layer,
        width: u32,
        height: u32,
        css: Option<f64>,
    },
    /// Cancel the running scroll. A `Shift` or `Scroll` follows in the same or the next frame.
    StopScroll,
    /// Give the box `translate3d(-px,0,0)`.
    Shift(f64),
    /// Give the box `translate3d(-from,0,0)`, then animate it linearly to `translate3d(-to,0,0)` in
    /// `ms` with fill "both". Set the animation's `startTime` to `start`: milliseconds of
    /// `performance.now()`, from the `now` that `render` was given. The transform is needed besides
    /// the animation: a browser may show a frame from just before `start`.
    Scroll {
        from: f64,
        to: f64,
        ms: f64,
        start: f64,
    },
    /// The marker is hidden at first.
    MarkerShown(bool),
    /// Give the marker `translate3d(0,px,0)`.
    MarkerY(f64),
    MarkerColor {
        color: String,
        border: &'static str,
    },
    MarkerOpacity(f64),
    /// `data-below`: no room for the tag above the marker.
    MarkerBelow(bool),
    /// `data-octave` ("low", "high" or empty) and the words of the tag. Without words keep the old
    /// ones, because the tag is still fading out.
    Octave {
        side: &'static str,
        tag: String,
    },
}

struct Word {
    start: f64,
    end: f64,
    text: String,
    /// The word goes on from the syllable before.
    joined: bool,
    width: f64,
    width_now: f64,
}

/// Notes of the common music, or of verses with their own.
struct Music {
    /// Lowest and highest note of each voice, then of all.
    ranges: [(f64, f64); 5],
    /// How far each note was sung in tune, as a beat; -1 is not at all.
    hits: [Vec<f32>; 4],
}

impl Music {
    fn new(lines: &Lines) -> Music {
        let ends = |notes: &[Note]| {
            let all = || notes.iter().map(|n| n.midi as f64);
            Some((all().reduce(f64::min)?, all().reduce(f64::max)?))
        };
        let own = PARTS.map(|p| ends(&lines[p as usize]));
        let all = own.iter().flatten().copied().reduce(|a, b| (a.0.min(b.0), a.1.max(b.1)));
        let [s, a, t, b] = own;
        Music {
            ranges: [
                s.unwrap_or((56.0, 74.0)),
                a.unwrap_or((53.0, 69.0)),
                t.unwrap_or((48.0, 65.0)),
                b.unwrap_or((41.0, 60.0)),
                all.unwrap_or((48.0, 72.0)),
            ],
            hits: PARTS.map(|p| vec![-1.0; lines[p as usize].len()]),
        }
    }
}

struct Song {
    score: Score,
    amen: f64,
    /// Name of a section where it starts, otherwise empty.
    sections: Vec<String>,
    /// By verse number, and by voice if the voices have words of their own.
    verses: Vec<(i32, Vec<Vec<Word>>)>,
    music: Vec<Music>,
}

fn words(verse: &Verse, total: f64) -> Vec<Word> {
    let mut sung: Vec<&Syllable> = verse.syllables.iter().collect();
    sort(&mut sung, |s| s.start);
    let word = |(i, s): (usize, &&Syllable)| {
        let text = s.label();
        Word {
            start: s.start,
            end: sung.get(i + 1).map_or(total.min(s.start + 2.0), |n| n.start.min(s.start + 4.0)),
            joined: i > 0 && sung[i - 1].hyphen,
            width: measure(WORD, &text),
            width_now: measure(WORD_NOW, &text),
            text,
        }
    };
    sung.iter().enumerate().map(word).collect()
}

fn voice_of(words: &[Vec<Word>], part: Part) -> &[Word] {
    words.get(part as usize).or(words.first()).map_or(&[], |w| w)
}

/// One round of the song: the verse on stage, or the one before or after it.
struct Round {
    verse: i32,
    /// Where it starts, counted from the verse on stage: before 0, 0, or after it.
    offset: f64,
    /// Beats it sings.
    len: f64,
}

impl Song {
    fn new(score: Score) -> Song {
        let name = |i: usize| score.phrases[i].section.as_deref().unwrap_or("").trim();
        let new = |i: usize| if i > 0 && name(i) == name(i - 1) { "" } else { name(i) };
        let own = score.verses.iter().any(|v| !v.own.is_empty());
        let voices = &PARTS[..if own { 4 } else { 1 }];
        let all = |v: &Verse| voices.iter().map(|&p| words(&v.sung_by(p), score.total)).collect();
        let mut verses: Vec<_> = score.verses.iter().map(|v| (v.number, all(v))).collect();
        sort(&mut verses, |v| v.0 as f64);
        let own = score.verse_music.iter().map(|m| Music::new(&m.1));
        Song {
            amen: amen_start(&score),
            sections: (0..score.phrases.len()).map(|i| new(i).into()).collect(),
            verses,
            music: std::iter::once(Music::new(&score.lines)).chain(own).collect(),
            score,
        }
    }

    /// Which of `music` a verse sings.
    fn music_of(&self, verse: i32) -> usize {
        self.score.verse_music.iter().position(|m| m.0.contains(&verse)).map_or(0, |i| i + 1)
    }

    fn words(&self, verse: i32, part: Part) -> Option<&[Word]> {
        self.verses.iter().find(|v| v.0 == verse).map(|v| voice_of(&v.1, part))
    }

    /// The words of a verse, or of the first when there is no such verse.
    fn words_or_first(&self, verse: i32, part: Part) -> &[Word] {
        self.words(verse, part).or(self.verses.first().map(|v| voice_of(&v.1, part))).unwrap_or(&[])
    }

    fn has_rail(&self, verse: i32, height: f64) -> bool {
        let captions =
            || self.score.phrases.iter().any(|p| p.caption.as_ref().is_some_and(|c| !c.is_empty()));
        self.score.lyrics
            && height >= 165.0
            && (self.words(verse, Part::Soprano).is_some_and(|w| !w.is_empty()) || captions())
    }

    /// The verse on stage with its neighbours: the singer sees across the seam between two verses.
    /// Only the last verse sings the Amen.
    fn rounds(&self, s: &State) -> Vec<Round> {
        let many = self.score.strophic && self.verses.len() > 1;
        let at = self.verses.iter().position(|v| v.0 == s.verse).filter(|_| many);
        let number = |i: usize| self.verses.get(i).map_or(1, |v| v.0);
        let last = self.verses.len().saturating_sub(1);
        let cut = many && self.amen < self.score.total - 0.1;
        let len = |i: usize| if cut && i < last { self.amen.max(0.5) } else { self.score.total };
        let here = Round { verse: s.verse, offset: 0.0, len: len(at.unwrap_or(last)) };
        let (mut before, mut after) =
            (at.filter(|i| *i > 0).map(|i| i - 1), at.filter(|i| *i < last).map(|i| i + 1));
        if s.repeat {
            before = before.or(Some(last));
            after = after.or(Some(0));
        }
        if s.range.is_some() {
            (before, after) = (None, None);
        }
        let before = before.map(|i| Round { verse: number(i), offset: -len(i), len: len(i) });
        let after = after.map(|i| Round { verse: number(i), offset: here.len, len: len(i) });
        before.into_iter().chain([here]).chain(after).collect()
    }

    /// The start of a phrase, a bar or the end when one is near, phrases first.
    fn snap(&self, beat: f64) -> f64 {
        let score = &self.score;
        let near = |beats: &mut dyn Iterator<Item = f64>| {
            beats
                .map(|b| ((beat - b).abs(), b))
                .filter(|n| n.0 <= SNAP_BEATS)
                .min_by(|a, b| a.0.total_cmp(&b.0))
        };
        let bars = (0..).map(|i| score.bar_start(i)).take_while(|b| *b <= score.total + 1e-6);
        let pickup = (score.pickup > 0.0).then_some(0.0);
        let bar = near(&mut pickup.into_iter().chain(bars).chain([score.total]));
        match (near(&mut score.phrases.iter().map(|p| p.start)), bar) {
            (Some(p), Some(b)) if p.0 > b.0 + 0.12 => b.1,
            (Some(p), _) => p.1,
            (None, b) => b.map_or(beat, |b| b.1),
        }
    }
}

/// Where beats and pitches are on a canvas.
#[derive(Clone, Copy)]
struct View {
    width: f64,
    /// The line, and the beat under it.
    now_x: f64,
    beat: f64,
    per_beat: f64,
    /// First and last beat in sight.
    left: f64,
    right: f64,
    top: f64,
    bottom: f64,
    /// Words run below `bottom`.
    rail: bool,
    low: f64,
    high: f64,
}

impl View {
    fn x(&self, beat: f64) -> f64 {
        self.now_x + (beat - self.beat) * self.per_beat
    }
    fn y(&self, midi: f64) -> f64 {
        self.bottom - (midi - self.low) / (self.high - self.low).max(1.0) * (self.bottom - self.top)
    }
    fn height(&self) -> f64 {
        (self.bottom - self.top).max(40.0)
    }
    fn semitone(&self) -> f64 {
        self.height() / (self.high - self.low).max(1.0)
    }
}

fn px_per_beat(width: f64) -> f64 {
    (54.0 + (width.max(240.0) - 360.0) * 0.018).clamp(48.0, 76.0)
}

/// Lines of the scale in sight, with the tonic as 0 and the fifth as 7.
fn scale(score: &Score, low: f64, high: f64) -> impl Iterator<Item = (i32, i32)> {
    let steps: [i32; 7] = match score.mode.as_str() {
        "minor" | "aeolian" => [0, 2, 3, 5, 7, 8, 10],
        "dorian" => [0, 2, 3, 5, 7, 9, 10],
        "phrygian" => [0, 1, 3, 5, 7, 8, 10],
        "lydian" => [0, 2, 4, 6, 7, 9, 11],
        "mixolydian" => [0, 2, 4, 5, 7, 9, 10],
        _ => [0, 2, 4, 5, 7, 9, 11],
    };
    let key = score.key;
    (low.ceil().max(0.0) as i32..=high.floor().min(127.0) as i32)
        .map(move |midi| (midi, (midi - key).rem_euclid(12)))
        .filter(move |l| steps.contains(&l.1))
}

pub fn note_name(midi: i32) -> String {
    let names = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
    format!("{}{}", names[midi.rem_euclid(12) as usize], midi.div_euclid(12) - 1)
}

/// One pass over one canvas.
struct Painter<'a> {
    pen: Pen<'a>,
    v: View,
    song: &'a Song,
    theme: &'a Theme,
    s: &'a State,
}

impl<'a> Painter<'a> {
    fn line(&mut self, x0: f64, y0: f64, x1: f64, y1: f64) {
        self.pen.begin_path();
        self.pen.move_to(x0, y0);
        self.pen.line_to(x1, y1);
        self.pen.stroke();
    }

    fn upright(&mut self, x: f64) {
        self.line(x, self.v.top, x, self.v.bottom);
    }

    fn bar(&mut self, x: f64, y: f64, w: f64, h: f64, r: f64) {
        self.pen.begin_path();
        self.pen.round_rect(x, y, w, h, r.min(w * 0.5).min(h * 0.5));
        self.pen.fill();
    }

    fn type_with(&mut self, font: &str, align: &str) {
        self.pen.font(font);
        self.pen.text_align(align);
        self.pen.text_baseline("middle");
    }

    fn clip(&mut self) {
        self.pen.save();
        self.pen.begin_path();
        self.pen.rect(0.0, self.v.top, self.v.width, self.v.height());
        self.pen.clip();
    }

    fn score(&mut self, rounds: &[Round], golden: &[i32]) {
        let (v, theme, s, song) = (self.v, self.theme, self.s, self.song);
        if let Some(range) = s.range {
            let (from, to) = (v.x(range.start).max(0.0), v.x(range.end).min(v.width));
            if to > from {
                self.pen.fill_style(theme.loop_wash);
                self.pen.fill_rect(from, v.top, to - from, v.height());
                self.pen.stroke_style(theme.loop_border);
                self.pen.line_width(1.5);
                self.pen.begin_path();
                for x in [from, to] {
                    self.pen.move_to(x, v.top);
                    self.pen.line_to(x, v.bottom);
                }
                self.pen.stroke();
            }
        }
        for (midi, step) in scale(&song.score, v.low, v.high) {
            let (color, width) = match step {
                0 => (theme.grid_tonic, 1.3),
                7 => (theme.grid_fifth, 1.1),
                _ => (theme.grid_scale, 1.0),
            };
            self.pen.stroke_style(color);
            self.pen.line_width(width);
            let y = v.y(midi as f64);
            self.line(0.0, y, v.width, y);
        }
        let mut bars = vec![];
        for r in rounds {
            self.bar_lines(r, &mut bars);
        }
        for r in rounds {
            self.sections(r, golden);
        }
        self.clip();
        for r in rounds {
            self.other_voices(r);
        }
        for r in rounds {
            self.my_part(r, golden);
        }
        self.type_with(SMALL, "left");
        self.pen.fill_style(theme.ink_muted);
        for (x, number) in bars {
            self.pen.fill_text(&number.to_string(), x + 5.0, v.top + 8.5);
        }
        self.pen.restore();
        if v.rail {
            self.rail(rounds);
        }
    }

    fn bar_lines(&mut self, r: &Round, bars: &mut Vec<(f64, usize)>) {
        let (v, score) = (self.v, &self.song.score);
        if r.offset > 0.0 {
            self.pen.stroke_style(self.theme.brass);
            self.pen.line_width(1.6);
            self.upright(v.x(r.offset));
        }
        let from = (v.left - r.offset).max(0.0);
        let to = r.len.min(v.right - r.offset);
        if to < from - 1e-6 {
            return;
        }
        self.pen.stroke_style(self.theme.measure_line);
        self.pen.line_width(1.25);
        if score.pickup > 0.0 && from <= 0.0 && to >= 0.0 {
            self.upright(v.x(r.offset));
        }
        // The verse on stage draws the bar line it shares with the one before.
        let last = if r.offset < 0.0 { (to + 1e-6).min(r.len - EPS) } else { to + 1e-6 };
        for i in 0.. {
            let start = score.bar_start(i);
            if start > last {
                break;
            }
            if start >= from - 1e-6 {
                let x = v.x(start + r.offset);
                self.upright(x);
                bars.push((x, i + 1));
            }
        }
    }

    fn mark(&mut self, beat: f64, color: &str, width: f64, ink: &str, text: &str) {
        let x = self.v.x(beat);
        self.pen.stroke_style(color);
        self.pen.line_width(width);
        self.line(x, 2.0, x, TOP - 2.0);
        self.pen.fill_style(ink);
        self.pen.fill_text(text, x + 5.0, TOP * 0.5);
    }

    /// The band on top: names of sections, and of the next verse at the seam.
    fn sections(&mut self, r: &Round, golden: &[i32]) {
        let (v, theme, song) = (self.v, self.theme, self.song);
        let here = r.offset == 0.0;
        self.type_with(MARK, "left");
        let seen = |beat: f64| beat >= v.left - 4.0 && beat <= v.right;
        if r.offset > 0.0 && seen(r.offset) && r.verse > 0 {
            self.mark(r.offset, theme.brass, 1.6, theme.brass, &format!("Verse {}", r.verse));
        }
        for (i, (phrase, name)) in song.score.phrases.iter().zip(&song.sections).enumerate() {
            let hidden = r.offset > 0.0 && phrase.start < 0.5; // under the name of the verse
            if name.is_empty() || phrase.start >= r.len - EPS || hidden || !seen(phrase.start + r.offset) {
                continue;
            }
            let (color, width, ink) = if here && golden.contains(&phrase.index) {
                (theme.gold_mark, 1.5, theme.gold_mark)
            } else if here && i as i32 == self.s.phrase {
                (theme.brass, 1.5, theme.brass)
            } else {
                (theme.border, 1.0, theme.ink_muted)
            };
            self.mark(phrase.start + r.offset, color, width, ink, name);
        }
    }

    /// The notes of a voice in sight, with the beat they start on here and their length.
    fn notes(&self, r: &Round, part: Part) -> impl Iterator<Item = (&'a Note, f64, f64)> + 'a {
        let (v, song, offset, len) = (self.v, self.song, r.offset, r.len);
        song.score.lines_for(r.verse)[part as usize].iter().filter_map(move |n| {
            let (start, long) = (n.start + offset, len.min(n.end()) - n.start);
            (n.start < len - EPS && long > EPS && start + long >= v.left && start <= v.right)
                .then_some((n, start, long))
        })
    }

    fn other_voices(&mut self, r: &Round) {
        let v = self.v;
        let height = (v.semitone() * 0.48).clamp(5.0, 12.0);
        for part in PARTS.into_iter().filter(|p| *p != self.s.part) {
            self.pen.fill_style(tint(part, self.theme.dark).main);
            for (note, start, long) in self.notes(r, part) {
                let midi = note.midi as f64;
                let (x, w) = (v.x(start), (long * v.per_beat - 1.5).max(4.0));
                let above = midi > v.high - 0.3;
                if above || midi < v.low + 0.3 {
                    // Outside the view: a hint at its edge.
                    self.pen.global_alpha(0.14);
                    self.pen.fill_rect(x, if above { v.top + 3.0 } else { v.bottom - 6.0 }, w, 3.0);
                } else {
                    self.pen.global_alpha(0.28);
                    self.bar(x, v.y(midi) - height * 0.5, w, height, height * 0.5);
                }
            }
        }
        self.pen.global_alpha(1.0);
    }

    /// A note of the singer: as high as the pitch may be off and still count as in tune.
    fn ribbon(&mut self, note: &Note, x: f64, w: f64) {
        let height = (self.v.semitone() * POCKET_CENTS * 2.0 / 100.0).max(12.0);
        let y = self.v.y(note.midi as f64) - height * 0.5;
        self.bar(x, y, w, height, (height * 0.35).min(8.0));
    }

    fn my_part(&mut self, r: &Round, golden: &[i32]) {
        let v = self.v;
        let colors = tint(self.s.part, self.theme.dark);
        let here = r.offset == 0.0;
        for (note, start, long) in self.notes(r, self.s.part) {
            let now = here && self.s.beat >= start - LEAD_IN && self.s.beat <= start + long;
            self.pen.fill_style(if here && golden.contains(&note.phrase) {
                self.theme.gold
            } else if now {
                colors.ribbon_active
            } else {
                colors.ribbon
            });
            self.ribbon(note, v.x(start), ribbon_width(note, long, &v));
        }
    }

    /// The words under the notes. A phrase caption stands in for them on the stage canvas.
    fn rail(&mut self, rounds: &[Round]) {
        let (v, theme, song) = (self.v, self.theme, self.song);
        self.pen.fill_style(theme.linen);
        self.pen.fill_rect(0.0, v.bottom, v.width, RAIL);
        self.pen.stroke_style(theme.border);
        self.pen.line_width(1.0);
        self.line(0.0, v.bottom, v.width, v.bottom);
        if song.words_or_first(self.s.verse, self.s.part).is_empty() {
            return;
        }
        self.type_with(WORD, "left");
        let mut edge = -100.0;
        for r in rounds {
            let words = match r.offset {
                0.0 => song.words_or_first(r.verse, self.s.part),
                _ => song.words(r.verse, self.s.part).unwrap_or(&[]),
            };
            if r.offset > 0.0 {
                let seam = v.x(r.offset);
                if (0.0..=v.width).contains(&seam) {
                    self.pen.stroke_style(theme.brass);
                    self.pen.line_width(1.25);
                    self.pen.global_alpha(0.55);
                    self.line(seam, v.bottom + 9.0, seam, v.bottom + RAIL - 9.0);
                    self.pen.global_alpha(1.0);
                }
                edge = f64::max(edge + 10.0, seam + 4.0);
            }
            if !words.is_empty() {
                edge = self.words(words, r, edge);
                if r.offset < 0.0 {
                    edge += 8.0;
                }
            }
        }
    }

    /// Sets words from the right edge of the last one, and returns the new edge.
    fn words(&mut self, words: &[Word], r: &Round, mut edge: f64) -> f64 {
        let (v, theme) = (self.v, self.theme);
        let y = v.bottom + RAIL * 0.5;
        for w in words.iter().filter(|w| w.start < r.len - EPS) {
            let (start, end) = (w.start + r.offset, w.end.min(r.len) + r.offset);
            if start < v.left - 2.0 || start > v.right + 1.0 {
                continue;
            }
            let now = r.offset == 0.0 && self.s.beat >= start && self.s.beat < end;
            let width = if now { w.width_now } else { w.width };
            let x = v.x(start).max(edge + if w.joined { 2.0 } else { 7.0 });
            if x > v.width + 24.0 {
                continue;
            }
            edge = x + width;
            if edge < -12.0 {
                continue;
            }
            if now {
                self.pen.fill_style(theme.lyric_highlight);
                self.bar(x - 5.0, y - 13.0, width + 10.0, 26.0, 6.0);
                self.pen.font(WORD_NOW);
            }
            self.pen.fill_style(if !now && start < self.s.beat { theme.ink_muted } else { theme.ink });
            self.pen.fill_text(&w.text, x, y);
            if now {
                self.pen.font(WORD);
            }
        }
        edge
    }

    /// The line itself, note names, count-in and caption.
    fn labels(&mut self, labels: &Labels) {
        let (v, theme) = (self.v, self.theme);
        self.pen.stroke_style(theme.now_line);
        self.pen.line_width(2.0);
        self.upright(v.now_x);
        self.type_with(SMALL, "left");
        for (midi, step) in scale(&self.song.score, v.low, v.high).filter(|l| l.1 % 7 == 0) {
            self.pen.fill_style(if step == 0 { theme.slate } else { theme.brass });
            let y = (v.y(midi as f64) - 7.0).min(v.bottom - 9.0).max(v.top + 22.0);
            self.pen.fill_text(&note_name(midi), 6.0, y);
        }
        if labels.count > 0.0 {
            self.pen.fill_style(theme.brass);
            self.type_with(COUNT, "center");
            self.pen.fill_text(&labels.count.to_string(), v.now_x, v.top + 22.0);
        }
        if let Some(caption) = &labels.caption {
            self.pen.fill_style(theme.ink);
            self.type_with(WORD, "center");
            self.pen.fill_text_within(caption, v.width * 0.5, v.bottom + RAIL * 0.5, v.width - 24.0);
        }
    }

    /// Fills each note green as far as it was sung in tune.
    fn hits(&mut self, notes: &[Note], hits: &[f32], shown: f64) {
        let v = self.v;
        self.pen.fill_style(self.theme.sage);
        self.pen.global_alpha(if self.theme.dark { 0.6 } else { 0.5 });
        for (note, hit) in notes.iter().zip(hits).take_while(|n| n.0.start <= shown + 0.1) {
            let hit = *hit as f64;
            if hit >= v.left && hit > note.start + 0.01 {
                let w = ((hit - note.start) * v.per_beat).max(4.0).min(ribbon_width(note, note.len, &v));
                self.ribbon(note, v.x(note.start), w);
            }
        }
        self.pen.global_alpha(1.0);
    }

    /// The sung line, one path for each run of one colour. `shown` is the beat at the line.
    fn trace(&mut self, trace: &VecDeque<Sung>, shown: f64) {
        let v = self.v;
        self.pen.line_cap("round");
        self.pen.line_join("round");
        self.pen.line_width(4.4);
        // The run being drawn, by its last reading.
        let mut run: Option<Run> = None;
        for (i, p) in trace.iter().enumerate() {
            let in_sight = p.beat >= v.left - 0.5 && p.beat <= shown + 0.08;
            let Some(midi) = p.midi.filter(|_| in_sight) else {
                if run.take().is_some() {
                    self.pen.stroke();
                }
                continue;
            };
            // Readings come every half pixel. One in each two pixels of the score is enough, and the
            // same ones stay as the score moves on.
            let cell = (p.beat * v.per_beat / 2.0).floor();
            if run.is_some_and(|r| r.cell == cell) && i + 1 < trace.len() {
                continue;
            }
            let (x, y) = (v.x(p.beat), v.y(midi as f64).min(v.bottom - 10.0).max(v.top + 10.0));
            // Steps of 10 cents; all up to 20 look alike, and so do all from 120. -1 is unknown.
            let off = p.cents.map_or(-1, |c| (round(c as f64 / 10.0).abs() as i32 * 10).clamp(20, 120));
            // The wake fades to the left in eight steps.
            let fade = (((p.beat - v.left) / (shown - v.left) * 8.0).ceil() / 8.0).max(0.125);
            let look = (off, fade * if p.sure { 0.92 } else { 0.55 });
            let joined = run.filter(|r| p.beat > r.beat && p.beat - r.beat <= MAX_TRACE_GAP);
            let mut from = (x, y);
            if let Some(r) = joined {
                from = ((r.x + x) * 0.5, (r.y + y) * 0.5);
                self.pen.quadratic_curve_to(r.x, r.y, from.0, from.1);
            }
            if joined.is_none_or(|r| r.look != look) {
                if run.is_some() {
                    self.pen.stroke();
                }
                self.pen.stroke_style(&self.theme.pitch((off >= 0).then_some(off as f64)));
                self.pen.global_alpha(look.1.min(1.0));
                self.pen.begin_path();
                self.pen.move_to(from.0, from.1);
                if joined.is_none() {
                    self.pen.line_to(x + 0.01, y); // a lone reading still shows as a dot
                }
            }
            run = Some(Run { beat: p.beat, x, y, cell, look });
        }
        if run.is_some() {
            self.pen.stroke();
        }
    }
}

fn lines(score: &Score, music: usize) -> &Lines {
    if music == 0 {
        &score.lines
    } else {
        &score.verse_music[music - 1].1
    }
}

/// The gap before a fresh attack separates repeated notes on one pitch.
fn ribbon_width(note: &Note, long: f64, v: &View) -> f64 {
    (long * v.per_beat - if note.articulated { 2.5 } else { 0.0 }).max(4.0)
}

#[derive(Clone, Copy)]
struct Run {
    beat: f64,
    x: f64,
    y: f64,
    cell: f64,
    /// Cents and opacity.
    look: (i32, f64),
}

/// One reading of the voice while the song plays.
struct Sung {
    beat: f64,
    midi: Option<f32>,
    /// Unknown when the reading is not sure.
    cents: Option<f32>,
    sure: bool,
}

/// The last pitch of the live voice.
#[derive(Clone, Copy)]
struct Heard {
    midi: f64,
    cents: Option<f64>,
    on_note: bool,
    sure: bool,
    at: f64,
}

/// The live voice, and what the marker element was last told.
#[derive(Default)]
struct Marker {
    heard: Option<Heard>,
    /// The newest reading is probably the speakers.
    echo: bool,
    /// The last three pitches.
    recent: Vec<f64>,
    recent_at: f64,
    /// Glides after `heard`.
    midi: Option<f64>,
    cents: Option<f64>,
    /// Whole octaves between the voice and its note, and since when.
    octave: i32,
    octave_since: f64,

    shown: bool,
    y: Option<f64>,
    color: String,
    opacity: Option<f64>,
    below: bool,
    octave_shown: i32,
}

/// Leaves an order only for news: each style written costs the browser work.
fn tell<T: PartialEq + Clone>(orders: &mut Vec<Order>, old: &mut T, new: T, order: impl FnOnce(T) -> Order) {
    if *old != new {
        *old = new.clone();
        orders.push(order(new));
    }
}

impl Marker {
    /// Drops single wrong readings, but follows a real step within two.
    fn steady(&mut self, midi: f64, now: f64) -> f64 {
        if (now - self.recent_at).abs() > 0.18 {
            self.recent.clear();
        }
        self.recent_at = now;
        if self.recent.len() == 3 {
            self.recent.remove(0);
        }
        self.recent.push(midi);
        match self.recent[..] {
            [a, b, c] => a.min(b).max(a.max(b).min(c)),
            [a, b] if (a - b).abs() < 0.85 => (a + b) * 0.5,
            _ => midi,
        }
    }

    fn hear_octave(&mut self, octave: i32, cents: f64, now: f64, orders: &mut Vec<Order>) {
        // A note that is simply wrong says nothing about the octave.
        if octave != 0 && cents.abs() > 150.0 {
            self.octave_since = now;
        } else if octave != self.octave {
            (self.octave, self.octave_since) = (octave, now);
        } else if now - self.octave_since >= OCTAVE_SETTLE_SEC {
            self.show_octave(octave, orders);
        }
    }

    fn show_octave(&mut self, octave: i32, orders: &mut Vec<Order>) {
        tell(orders, &mut self.octave_shown, octave, |n| {
            let side = ["low", "", "high"][(n.signum() + 1) as usize];
            let tag = match n.abs() {
                0 => String::new(),
                1 => format!("Octave too {side}"),
                n => format!("{n} octaves too {side}"),
            };
            Order::Octave { side, tag }
        });
    }

    fn hide(&mut self, orders: &mut Vec<Order>) {
        (self.midi, self.cents) = (None, None);
        tell(orders, &mut self.shown, false, Order::MarkerShown);
    }

    fn glide(&mut self, v: &View, theme: &Theme, now: f64, dt: f64, orders: &mut Vec<Order>) {
        let Some(h) = self.heard.filter(|h| now - h.at <= 0.55) else { return self.hide(orders) };
        let age = (now - h.at).max(0.0);
        let sure = h.sure && !self.echo;
        let dt = dt.max(0.004);
        // Calm on held notes and at once on steps, because a slow glide would show pitches that were
        // never sung.
        let midi = self.midi.map_or(h.midi, |m| {
            let (by, size) = (h.midi - m, (h.midi - m).abs());
            let slow = 0.045 - 0.029 * ((size - 0.3) / 0.55).max(0.0);
            m + by * if size >= 0.85 { 1.0 } else { 1.0 - (-dt / slow).exp() }
        });
        self.midi = Some(midi);
        let goal = h.cents.filter(|_| sure && h.on_note);
        self.cents = goal.map(|to| self.cents.map_or(to, |c| c + (to - c) * (1.0 - (-dt / 0.055).exp())));

        let y = v.y(midi).min(v.bottom - 14.0).max(v.top + 14.0);
        let color = theme.pitch(self.cents.or(h.cents).filter(|_| sure));
        let opacity = if age <= 0.28 { 1.0 } else { (1.0 - (age - 0.28) / 0.27).max(0.0) };
        tell(orders, &mut self.shown, true, Order::MarkerShown);
        tell(orders, &mut self.y, Some(round_to(y, 10.0)), |y| Order::MarkerY(y.unwrap_or(0.0)));
        tell(orders, &mut self.color, color, |color| Order::MarkerColor { color, border: theme.background });
        tell(orders, &mut self.opacity, Some(opacity), |o| Order::MarkerOpacity(o.unwrap_or(1.0)));
        if self.octave_shown != 0 {
            tell(orders, &mut self.below, y < TOP + 20.0, Order::MarkerBelow);
        }
    }
}

/// How the box moves. While the song plays steadily the browser moves it.
#[derive(Default)]
struct Scroll {
    /// The browser's own scroll: shift at the start, start time and pixels per second.
    run: Option<(f64, f64, f64)>,
    /// The shift last ordered, none while unknown.
    shift: Option<f64>,
    /// Beat and time since when the song plays steadily; their growth gives the tempo.
    since: Option<(f64, f64)>,
}

struct Drag {
    pointer: i32,
    x: f64,
    beat: f64,
    /// Where the song would go on, once the pointer has moved far enough to mean it.
    to: Option<f64>,
}

/// What the stage canvas depends on.
#[derive(Clone, PartialEq)]
struct Labels {
    song: (u32, usize, Part, bool),
    space: [f64; 6],
    count: f64,
    caption: Option<String>,
}

pub struct Roll {
    /// Drawing for each canvas (see `Pen`), and other orders. The host takes them after each `render`;
    /// a list that is not empty repaints its whole canvas.
    pub stage: Vec<f32>,
    pub strip: Vec<f32>,
    pub ink: Vec<f32>,
    pub orders: Vec<Order>,

    width: f64,
    height: f64,
    /// Canvas pixels per CSS pixel, and the screen's own.
    dpr: f64,
    screen_dpr: f64,

    song: Option<Song>,
    /// Counts the songs opened.
    opened: u32,
    music: usize,
    part: Part,
    /// Beats of the verse on stage.
    len: f64,
    low: f64,
    high: f64,
    /// The view already shows this song, so a new range is reached smoothly.
    settled: bool,
    golden: Vec<i32>,

    trace: VecDeque<Sung>,
    last_beat: f64,
    /// The newest beats with something sung, and sung in tune.
    last_voiced: f64,
    last_hit: f64,
    marker: Marker,
    drag: Option<Drag>,

    dirty: bool,
    ink_dirty: bool,
    marker_dirty: bool,
    playing: bool,
    ink_shown: bool,
    /// The state on the strip, with the notes and syllables that are lit.
    drawn: Option<(State, [usize; 4])>,
    labels: Option<Labels>,
    /// The beat under the line while the box is not shifted.
    anchor: f64,
    scroll: Scroll,
    last_render: f64,
}

impl Default for Roll {
    fn default() -> Roll {
        Roll::new()
    }
}

impl Roll {
    pub fn new() -> Roll {
        let mut roll = Roll {
            stage: vec![],
            strip: vec![],
            ink: vec![],
            orders: vec![],
            width: 390.0,
            height: 460.0,
            dpr: 1.0,
            screen_dpr: 1.0,
            song: None,
            opened: 0,
            music: 0,
            part: Part::Soprano,
            len: f64::INFINITY,
            low: 54.0,
            high: 74.0,
            settled: false,
            golden: vec![],
            trace: VecDeque::new(),
            last_beat: f64::NEG_INFINITY,
            last_voiced: f64::NEG_INFINITY,
            last_hit: f64::NEG_INFINITY,
            marker: Marker::default(),
            drag: None,
            dirty: true,
            ink_dirty: false,
            marker_dirty: true,
            playing: false,
            ink_shown: false,
            drawn: None,
            labels: None,
            anchor: 0.0,
            scroll: Scroll::default(),
            last_render: 0.0,
        };
        roll.size();
        roll
    }

    pub fn open(&mut self, score: Score) {
        self.len = score.total;
        self.song = Some(Song::new(score));
        self.opened += 1;
        self.music = 0;
        self.settled = false;
        self.golden.clear();
        self.clear();
    }

    /// CSS pixels, and the screen's pixels per CSS pixel.
    pub fn resize(&mut self, width: f64, height: f64, dpr: f64) {
        self.screen_dpr = if dpr > 0.0 { dpr } else { 1.0 };
        let new = (round(width).max(1.0), round(height).max(1.0), self.screen_dpr.clamp(1.0, 2.0));
        if new != (self.width, self.height, self.dpr) {
            // ponytail: at most 2: the 3 of a phone costs 2.25 times the pixels for no visible gain.
            (self.width, self.height, self.dpr) = new;
            self.dirty = true;
            self.size();
        }
    }

    /// The strip is wider than the screen by this much, which is how far it can scroll.
    /// ponytail: a third of the screen. Notes and syllables repaint it a few times a second anyway,
    /// and each frame costs more the wider it is.
    fn room(&self) -> f64 {
        round(self.width / 3.0).clamp(120.0, 320.0)
    }

    fn size(&mut self) {
        let strip = self.width + self.room();
        // Ink ends at the line, plus however far the strip has scrolled.
        let ink = (strip - self.width * (1.0 - NOW_LINE)).ceil() + 8.0;
        let px = |css: f64| round(css * self.dpr) as u32;
        let height = px(self.height);
        self.orders.extend([
            Order::Size { layer: Layer::Stage, width: px(self.width), height, css: None },
            Order::Size { layer: Layer::Strip, width: px(strip), height, css: Some(strip) },
            Order::Size { layer: Layer::Ink, width: px(ink), height, css: Some(ink) },
        ]);
        self.stop_scroll();
    }

    /// Something still moves or waits to be drawn, so `render` is needed soon.
    pub fn wants_frame(&self) -> bool {
        self.dirty || self.ink_dirty || self.marker_dirty || self.playing || self.marker.midi.is_some()
    }

    /// The browser scrolls the score, so motion alone needs no `render`.
    pub fn scrolls_itself(&self) -> bool {
        self.scroll.run.is_some()
    }

    pub fn trace_count(&self) -> usize {
        self.trace.len()
    }

    pub fn is_golden(&self, phrase: i32) -> bool {
        self.golden.contains(&phrase)
    }

    pub fn mark_golden(&mut self, phrase: i32) {
        if !self.is_golden(phrase) {
            self.golden.push(phrase);
            self.dirty = true;
        }
    }

    pub fn reset_golden(&mut self) {
        self.golden.clear();
        self.dirty = true;
    }

    /// Share of a phrase that was sung in tune.
    pub fn hit_ratio(&self, phrase: i32, part: Part) -> f64 {
        let Some(song) = &self.song else { return 0.0 };
        let (mut all, mut hit) = (0.0, 0.0);
        for (note, end) in self.notes(song, part).iter().zip(&song.music[self.music].hits[part as usize]) {
            if note.phrase == phrase {
                all += note.len.max(0.0);
                hit += (*end as f64 - note.start).min(note.len).max(0.0);
            }
        }
        if all > 0.0 {
            (hit / all).min(1.0)
        } else {
            0.0
        }
    }

    /// The notes on stage.
    fn notes<'a>(&self, song: &'a Song, part: Part) -> &'a [Note] {
        &lines(&song.score, self.music)[part as usize]
    }

    fn clear_hits(&mut self) {
        self.dirty = true;
        self.ink_dirty = true;
        self.last_hit = f64::NEG_INFINITY;
        for music in self.song.iter_mut().flat_map(|s| &mut s.music) {
            music.hits.iter_mut().for_each(|h| h.fill(-1.0));
        }
    }

    /// Forgets what was sung, but keeps the marker of the live voice.
    pub fn clear_ink(&mut self) {
        self.trace.clear();
        self.last_beat = f64::NEG_INFINITY;
        self.last_voiced = f64::NEG_INFINITY;
        self.clear_hits();
    }

    pub fn reset_marker(&mut self) {
        self.dirty = true;
        self.marker.hide(&mut self.orders);
        self.marker.show_octave(0, &mut self.orders);
        self.marker.octave = 0;
        self.marker.heard = None;
        self.marker.echo = false;
        self.marker.recent.clear();
    }

    pub fn clear(&mut self) {
        self.clear_ink();
        self.reset_marker();
    }

    /// The next verse has begun: the line just sung moves to the left of its start.
    pub fn wrap_verse(&mut self) {
        let by = self.song.as_ref().map_or(0.0, |s| s.amen);
        if by <= 0.0 {
            return self.clear_ink();
        }
        self.trace.iter_mut().for_each(|p| p.beat -= by);
        self.last_beat -= by;
        self.last_voiced -= by;
        self.clear_hits();
    }

    /// A reading of the voice. While the song does not play, it only moves the marker.
    /// `now` is on the clock of `render`.
    pub fn push(&mut self, f: &Frame, playing: bool, now: f64) {
        if f.midi.is_some() {
            self.marker_dirty = true;
            self.ink_dirty |= playing;
        }
        self.marker.echo = f.echo;
        // Shown in the octave of the note, so singers an octave away see themselves too.
        let sung = f.midi.filter(|_| !f.echo).map(|midi| match f.target.zip(f.cents) {
            Some((target, cents)) => {
                let folded = target as f64 + cents / 100.0;
                let octave = round((midi - folded) / 12.0) as i32;
                self.marker.hear_octave(octave, cents, now, &mut self.orders);
                folded
            }
            None => midi,
        });
        if playing && f.beat < self.last_beat - 0.5 {
            self.clear_ink(); // a loop began again
        }
        let sure = f.zone != Zone::Uncertain;
        let midi = sung.map(|m| self.marker.steady(m, now));
        if let Some(midi) = midi {
            let on_note = f.target.is_some();
            self.marker.heard = Some(Heard { midi, cents: f.cents, on_note, sure, at: now });
        }
        if !playing {
            return;
        }
        if self.trace.len() == TRACE_READINGS {
            self.trace.pop_front();
        }
        let cents = f.cents.filter(|_| sure).map(|c| c as f32);
        self.trace.push_back(Sung { beat: f.beat, midi: midi.map(|m| m as f32), cents, sure });
        self.last_beat = f.beat;
        if midi.is_some() {
            self.last_voiced = f.beat;
            if f.zone == Zone::Pocket && !f.grace {
                self.hit(f.beat);
            }
        }
    }

    fn hit(&mut self, beat: f64) {
        let Some(song) = &mut self.song else { return };
        let hits = &mut song.music[self.music].hits[self.part as usize];
        let notes = &lines(&song.score, self.music)[self.part as usize];
        let near = notes.iter().zip(hits).find(|(n, _)| beat <= n.end() + 0.08);
        if let Some((note, hit)) = near.filter(|(n, _)| beat >= n.start - 0.08) {
            let to = beat.max(note.start).min(note.end());
            if to > *hit as f64 {
                *hit = to as f32;
                self.last_hit = self.last_hit.max(to);
            }
        }
    }

    pub fn pointer_down(&mut self, x: f64, pointer: i32, beat: f64) {
        if self.song.is_some() {
            self.dirty = true;
            self.drag = Some(Drag { pointer, x, beat, to: None });
        }
    }

    /// Where a drag at `x` leads, once it is one.
    fn dragged(&self, x: f64, pointer: i32) -> Option<(&Drag, Option<f64>)> {
        let d = self.drag.as_ref().filter(|d| d.pointer == pointer)?;
        let by = x - d.x;
        let to = self.within(d.beat - by / px_per_beat(self.width));
        Some((d, (d.to.is_some() || by.abs() >= DRAG_PX).then_some(to)))
    }

    fn within(&self, beat: f64) -> f64 {
        beat.min(self.len).max(0.0)
    }

    pub fn pointer_move(&mut self, x: f64, pointer: i32) {
        let Some((_, to)) = self.dragged(x, pointer) else { return };
        self.dirty = true;
        if let Some(d) = &mut self.drag {
            d.to = to;
        }
    }

    /// The beat under the line while the singer drags the score.
    pub fn scrubbing(&self) -> Option<f64> {
        self.drag.as_ref()?.to
    }

    /// Ends a drag or a tap at `x`; `local_x` is the same from the left edge of the canvas. Returns
    /// the beat to play from, if it changes.
    pub fn pointer_up(&mut self, x: f64, pointer: i32, local_x: f64) -> Option<f64> {
        let (d, to) = self.dragged(x, pointer)?;
        let from = d.beat;
        let tapped = from + (local_x - self.width * NOW_LINE) / px_per_beat(self.width);
        let snapped = self.song.as_ref()?.snap(to.unwrap_or(self.within(tapped))).min(self.len);
        self.drag = None;
        self.dirty = true;
        if to.is_none() && (snapped - from).abs() < 0.25 {
            return None;
        }
        self.clear_ink();
        Some(snapped)
    }

    pub fn pointer_cancel(&mut self, pointer: i32) {
        if self.drag.as_ref().is_some_and(|d| d.pointer == pointer) {
            self.drag = None;
            self.dirty = true;
        }
    }

    /// Moves the range of pitches in sight towards what the state asks for. True if it moved.
    fn zoom(&mut self, s: &State) -> bool {
        let Some(song) = &self.song else { return false };
        let (range, span) = if s.wide { (4, 16.0) } else { (s.part as usize, 12.0) };
        let (low, high) = song.music[self.music].ranges[range];
        let pad = 2.0 + ((span - (high - low + 4.0)) / 2.0).max(0.0);
        let glide = self.settled && s.playing;
        let near = |now: f64, to: f64| {
            let next = now + (to - now) * 0.18;
            if !glide || (to - next).abs() < 0.02 {
                to
            } else {
                next
            }
        };
        let old = (self.low, self.high);
        (self.low, self.high) = (near(old.0, low - pad), near(old.1, high + pad));
        self.settled = true;
        old != (self.low, self.high)
    }

    /// Which notes and syllables are lit at a beat, and how many syllables are over.
    fn lit(&self, s: &State) -> [usize; 4] {
        let beat = s.beat;
        let Some(song) = &self.song else { return [0; 4] };
        let [mut now, mut next, mut begun, mut word] = [0; 4];
        let sung = self.notes(song, s.part).iter().enumerate();
        for (i, n) in sung.take_while(|n| n.1.start <= beat + LEAD_IN) {
            let end = self.len.min(n.end());
            if n.start >= self.len - EPS || end - n.start <= EPS {
                continue;
            }
            if beat >= n.start && beat <= end {
                now += i + 1; // on the seam of two notes both are lit
            } else if n.start > beat {
                next = i + 1;
            }
        }
        let words = song.words_or_first(s.verse, s.part).iter().enumerate();
        for (i, w) in words.take_while(|w| w.1.start <= beat && w.1.start < self.len - EPS) {
            begun += (w.start < beat) as usize;
            if beat < w.end.min(self.len) {
                word = i + 1;
            }
        }
        [now, next, begun, word]
    }

    fn view(&self, width: f64, beat: f64, verse: i32) -> View {
        let (now_x, per_beat) = (self.width * NOW_LINE, px_per_beat(self.width));
        let rail = self.song.as_ref().is_some_and(|s| s.has_rail(verse, self.height));
        View {
            width,
            now_x,
            beat,
            per_beat,
            left: beat - now_x / per_beat,
            right: beat + (width - now_x) / per_beat,
            top: TOP,
            bottom: self.height - if rail { RAIL } else { 10.0 },
            rail,
            low: self.low,
            high: self.high,
        }
    }

    /// Repaints one canvas; `draw` is skipped before the first song.
    fn paint(
        &self,
        layer: Layer,
        out: &mut Vec<f32>,
        words: &mut Words,
        v: View,
        s: &State,
        draw: impl FnOnce(&mut Painter),
    ) {
        out.clear();
        let mut pen = Pen { words, out };
        pen.save();
        pen.set_transform(self.dpr, 0.0, 0.0, self.dpr, 0.0, 0.0);
        let theme = theme(s.dark);
        if layer == Layer::Strip {
            pen.fill_style(theme.background);
            pen.fill_rect(0.0, 0.0, v.width, self.height);
        } else {
            pen.clear_rect(0.0, 0.0, v.width, self.height);
        }
        if let Some(song) = &self.song {
            draw(&mut Painter { pen: Pen { words: pen.words, out: pen.out }, v, song, theme, s });
        }
        pen.restore();
    }

    /// Draws what changed. `now` is `performance.now()` in seconds.
    pub fn render(&mut self, s: &State, now: f64, words: &mut Words) {
        let music = self.song.as_ref().map_or(0, |g| g.music_of(s.verse));
        self.dirty |= music != self.music;
        self.music = music;
        let dt = if self.last_render > 0.0 && now > self.last_render {
            (now - self.last_render).min(0.05)
        } else {
            0.016
        };
        self.last_render = now;
        self.part = s.part;
        let scrubbing = self.scrubbing().is_some();
        let beat = self.scrubbing().unwrap_or(s.beat);
        let s = &State { beat, ..*s };
        let steady = s.playing && !scrubbing;
        let per_beat = px_per_beat(self.width);
        let (room, strip_width) = (self.room(), self.width + self.room());

        let zoomed = self.zoom(s);
        let drawn = Some((State { beat: 0.0, ..*s }, self.lit(s)));
        let changed = drawn != self.drawn;
        self.drawn = drawn;
        let mut shift = (beat - self.anchor) * per_beat;
        let fits = (0.0..=room).contains(&shift);
        let redraw = self.dirty || changed || zoomed || !fits;
        // While the browser scrolls, repaint in place. Moving the anchor swaps pixels and position
        // together, and Safari can show the two a frame apart.
        let moved = redraw && !(steady && fits);
        if moved {
            // A drag can go either way, so it gets room on both sides.
            self.anchor = if scrubbing { beat - room * 0.5 / per_beat } else { beat };
            shift = (beat - self.anchor) * per_beat;
            self.stop_scroll();
        }
        if redraw {
            self.dirty = false;
            let v = self.view(strip_width, self.anchor, s.verse);
            let mut rounds = self.song.as_ref().map_or(vec![], |g| g.rounds(s));
            self.len = rounds.iter().find(|r| r.offset == 0.0).map_or(self.len, |r| r.len);
            rounds.retain(|r| match r.offset {
                0.0 => true,
                before if before < 0.0 => v.left < -EPS,
                after => v.right > after + EPS,
            });
            let mut out = take(&mut self.strip);
            self.paint(Layer::Strip, &mut out, words, v, s, |p| p.score(&rounds, &self.golden));
            self.strip = out;
        }
        let shown = self.anchor + self.move_box(shift, beat, now, steady, per_beat) / per_beat;

        let mut v = self.view(self.width, beat, s.verse);
        let labels = self.labels(s, &v);
        let old = self.labels.replace(labels.clone());
        let still = old.as_ref().is_some_and(|o| o.song == labels.song && o.space == labels.space);
        if old.as_ref() != Some(&labels) {
            let mut out = take(&mut self.stage);
            self.paint(Layer::Stage, &mut out, words, v, s, |p| p.labels(&labels));
            self.stage = out;
        }

        v = self.view(strip_width, self.anchor, s.verse);
        v.left = shown - v.now_x / per_beat;
        let ink = self.last_voiced >= v.left - 0.5 || self.last_hit >= v.left;
        if self.ink_dirty || !still || ((ink || self.ink_shown) && (moved || zoomed)) {
            self.ink_dirty = false;
            self.ink_shown = ink;
            let mut out = take(&mut self.ink);
            self.paint(Layer::Ink, &mut out, words, v, s, |p| {
                p.clip();
                if self.last_hit >= v.left {
                    let hits = &p.song.music[self.music].hits[s.part as usize];
                    p.hits(self.notes(p.song, s.part), hits, shown);
                }
                p.trace(&self.trace, shown);
                p.pen.restore();
            });
            self.ink = out;
        }
        if self.song.is_some() && (self.marker_dirty || zoomed || self.marker.midi.is_some()) {
            self.marker_dirty = false;
            self.marker.glide(&v, theme(s.dark), now, dt, &mut self.orders);
        }
        self.playing = s.playing;
    }

    fn labels(&self, s: &State, v: &View) -> Labels {
        let caption = self.song.as_ref().and_then(|g| {
            let silent = v.rail && g.words_or_first(s.verse, s.part).is_empty();
            let phrase = g.score.phrases.get(usize::try_from(s.phrase).ok()?).filter(|_| silent)?;
            phrase.caption.as_deref().map(str::trim).filter(|c| !c.is_empty()).map(Into::into)
        });
        Labels {
            song: (self.opened, self.music, s.part, s.dark),
            space: [self.width, self.height, self.dpr, self.low, self.high, v.bottom],
            count: s.count.max(0.0).ceil(),
            caption,
        }
    }

    fn stop_scroll(&mut self) {
        if self.scroll.run.take().is_some() {
            self.orders.push(Order::StopScroll);
        }
        self.scroll.shift = None;
    }

    /// Brings the box to `shift` pixels and returns where it is. In steady playing the browser takes
    /// over, and is set right only when it drifts from the audio clock by more than 2 pixels.
    fn move_box(&mut self, shift: f64, beat: f64, now: f64, steady: bool, per_beat: f64) -> f64 {
        let room = self.room();
        if let Some((from, start, speed)) = self.scroll.run {
            let there = from + (now - start) * speed;
            let drift = (there - shift).abs();
            if steady && drift <= 2.0 && there <= room {
                return there;
            }
            // A jump, or drifting again soon after: the tempo is a new one.
            if drift > 8.0 || (drift > 2.0 && now - start < 1.0) {
                self.scroll.since = None;
            }
            self.stop_scroll();
        }
        let since = self.scroll.since.filter(|s| steady && beat >= s.0).unwrap_or((beat, now));
        self.scroll.since = steady.then_some(since);
        let span = now - since.1;
        if steady && span >= 0.25 {
            let speed = (beat - since.0) / span * per_beat;
            let sec = (room - shift) / speed;
            if speed > 1.0 && sec > 0.05 {
                self.orders.push(Order::Scroll {
                    from: shift,
                    to: room,
                    ms: sec * 1000.0,
                    start: now * 1000.0,
                });
                self.scroll.run = Some((shift, now, speed));
                return shift;
            }
        }
        // On whole screen pixels the score stays sharp.
        let snapped = round_to(shift, self.screen_dpr);
        tell(&mut self.orders, &mut self.scroll.shift, Some(snapped), |_| Order::Shift(snapped));
        snapped
    }
}

/// `["roll", what, ...]`; "render" answers with everything the host would take.
#[cfg(feature = "oracle")]
pub fn oracle(call: &crate::json::Json) -> crate::json::Json {
    use crate::json::{Json, NULL};
    use std::cell::RefCell;
    thread_local!(static ROLL: RefCell<(Roll, Words)> = RefCell::new((Roll::new(), Words::default())));

    let arg = |i: usize| call.arr().get(i + 1).unwrap_or(&NULL);
    let num = |i: usize| arg(i).num().unwrap_or(0.0);
    let int = |i: usize| num(i) as i32;
    let part = |v: &Json| Part::from_name(v.str().unwrap()).unwrap();
    let floats = |v: Vec<f32>| Json::Arr(v.into_iter().map(|n| Json::Num(n as f64)).collect());
    let order = |o: Order| -> Json {
        let layer = |l: Layer| ["stage", "strip", "ink"][l as usize];
        Json::Arr(match o {
            Order::Size { layer: l, width, height, css } => {
                vec![
                    "size".into(),
                    layer(l).into(),
                    (width as f64).into(),
                    (height as f64).into(),
                    css.into(),
                ]
            }
            Order::StopScroll => vec!["stop".into()],
            Order::Shift(px) => vec!["shift".into(), px.into()],
            Order::Scroll { from, to, ms, start } => {
                vec!["scroll".into(), from.into(), to.into(), ms.into(), start.into()]
            }
            Order::MarkerShown(on) => vec!["shown".into(), on.into()],
            Order::MarkerY(y) => vec!["y".into(), y.into()],
            Order::MarkerColor { color, border } => vec!["color".into(), color.into(), border.into()],
            Order::MarkerOpacity(o) => vec!["opacity".into(), o.into()],
            Order::MarkerBelow(on) => vec!["below".into(), on.into()],
            Order::Octave { side, tag } => vec!["octave".into(), side.into(), tag.into()],
        })
    };
    ROLL.with_borrow_mut(|(roll, words)| {
        match arg(0).str().unwrap() {
            "new" => (*roll, *words) = (Roll::new(), Words::default()),
            "open" => roll.open(Score::read(arg(1))),
            "resize" => roll.resize(num(1), num(2), num(3)),
            "push" => {
                let f = arg(1);
                let zones = ["uncertain", "in-pocket", "drift", "off-pitch"];
                let zone = [Zone::Uncertain, Zone::Pocket, Zone::Drift, Zone::Off]
                    [zones.iter().position(|z| f.get("zone").str() == Some(z)).unwrap()];
                let frame = Frame {
                    beat: f.get("beat").num().unwrap(),
                    midi: f.get("midiFloat").num(),
                    target: f.get("targetMidi").int(),
                    cents: f.get("centsDelta").num(),
                    zone,
                    grace: f.get("isOnsetGrace").bool().unwrap(),
                    echo: f.get("isBleedUncertain").bool().unwrap(),
                    ..Frame::default()
                };
                roll.push(&frame, arg(2).bool().unwrap(), num(3));
            }
            "render" => {
                let s = arg(1);
                let range = s.get("loop");
                let state = State {
                    beat: s.get("currentBeat").num().unwrap(),
                    part: part(s.get("myPart")),
                    wide: s.get("zoomMode").str() == Some("full-satb"),
                    verse: s.get("activeVerseNumber").int().unwrap(),
                    phrase: s.get("activePhraseIndex").int().unwrap(),
                    range: range.get("startBeat").num().map(|start| Loop {
                        start,
                        end: range.get("endBeat").num().unwrap(),
                        phrase: range.get("phraseIndex").int(),
                    }),
                    repeat: s.get("loopSong").bool().unwrap(),
                    count: s.get("countInBeatsRemaining").num().unwrap(),
                    playing: s.get("isPlaying").bool().unwrap(),
                    dark: arg(3).bool().unwrap(),
                };
                let wanted = roll.wants_frame();
                roll.render(&state, num(2), words);
                return crate::obj! {
                    "wanted": wanted, "wants": roll.wants_frame(), "scrolls": roll.scrolls_itself(),
                    "trace": roll.trace_count(), "words": take(&mut words.fresh),
                    "stage": floats(take(&mut roll.stage)), "strip": floats(take(&mut roll.strip)),
                    "ink": floats(take(&mut roll.ink)),
                    "orders": Json::Arr(take(&mut roll.orders).into_iter().map(order).collect()),
                };
            }
            "down" => roll.pointer_down(num(1), int(2), num(3)),
            "move" => {
                roll.pointer_move(num(1), int(2));
                return roll.scrubbing().into();
            }
            "up" => return roll.pointer_up(num(1), int(2), num(3)).into(),
            "cancel" => roll.pointer_cancel(int(1)),
            "golden" => {
                roll.mark_golden(int(1));
                return roll.is_golden(int(1)).into();
            }
            "ungold" => roll.reset_golden(),
            "ratio" => return roll.hit_ratio(int(1), part(arg(2))).into(),
            "wrap" => roll.wrap_verse(),
            "clear" => roll.clear(),
            "clear ink" => roll.clear_ink(),
            "reset marker" => roll.reset_marker(),
            // All colours of one voice and of the view, in the order of their declaration.
            "colors" => {
                let dark = arg(2).bool().unwrap();
                let c = tint(part(arg(1)), dark);
                let t = theme(dark);
                return Json::Arr(vec![
                    Json::from(vec![
                        c.main,
                        c.soft,
                        c.border,
                        c.glow,
                        c.ribbon,
                        c.ribbon_active,
                    ]),
                    floats(c.rgb.to_vec()),
                    t.dark.into(),
                    Json::from(vec![
                        t.background,
                        t.linen,
                        t.border,
                        t.ink,
                        t.ink_muted,
                        t.brass,
                        t.slate,
                        t.sage,
                        t.amber,
                        t.terracotta,
                        t.neutral_dot,
                        t.grid_scale,
                        t.grid_fifth,
                        t.grid_tonic,
                        t.measure_line,
                        t.loop_wash,
                        t.loop_border,
                        t.now_line,
                        t.lyric_highlight,
                    ]),
                    Json::from((-1..140).map(|c| t.pitch((c >= 0).then_some(c as f64))).collect::<Vec<_>>()),
                ]);
            }
            other => panic!("{other}"),
        }
        Json::Null
    })
}
