//! Which note sounds at which beat, across verses, loops and the Amen.
use crate::score::*;
use crate::small::sort;

pub const BEAT_TOLERANCE: f64 = 0.02;
/// Rest before each verse after the first, so singers can find the new line.
pub const VERSE_GAP: f64 = 2.0;

#[derive(Clone, Copy, Debug)]
pub struct Event {
    pub note: Note,
    /// False when a tie holds the note before.
    pub strikes: bool,
    /// First and last beat of the whole tied note.
    pub onset: f64,
    pub release: f64,
}

pub type Events = [Vec<Event>; LINES];

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Segment {
    pub verse: i32,
    /// Beats of the score this verse sings, from 0.
    pub end: f64,
    /// Its place in the whole performance.
    pub from: f64,
    pub to: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Loop {
    pub start: f64,
    pub end: f64,
    pub phrase: Option<i32>,
}

/// One key to press.
#[derive(Clone, Copy, Debug)]
pub struct Slice {
    /// Which music, see `Timeline::music`.
    pub music: usize,
    pub line: usize,
    pub midi: i32,
    pub beat: f64,
    pub len: f64,
    /// Beats since playing started.
    pub at: f64,
}

pub struct Timeline {
    pub score: Score,
    /// The common notes, then those of verses with their own.
    pub music: Vec<Events>,
    pub amen: f64,
    pub segments: Vec<Segment>,
    pub total: f64,
}

fn letters(s: &str) -> String {
    s.chars().filter(char::is_ascii_alphabetic).collect::<String>().to_ascii_lowercase()
}

/// Start of a closing Amen that only the last verse sings, or the end of the song.
pub fn amen_start(score: &Score) -> f64 {
    if !score.strophic || score.verses.len() <= 1 {
        return score.total;
    }
    let mut start = score.total;
    for p in score.phrases.iter().skip(1).rev() {
        let name = p.section.as_deref().unwrap_or("").trim().to_ascii_lowercase();
        let named = name.strip_prefix("amen").is_some_and(|rest| {
            !rest.starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_')
        });
        if !(named && p.start > 0.0 && p.start < start) {
            break;
        }
        start = p.start;
    }
    if start < score.total {
        return start;
    }
    // Otherwise: the last verse ends on "A-men" after every other verse has stopped.
    let verses = by_number(score);
    let (last, earlier) = verses.split_last().unwrap();
    let sung_until = (earlier.iter().flat_map(|v| &v.syllables)).fold(-1.0, |m: f64, s| m.max(s.start));
    let words = &last.syllables;
    if words.len() >= 2 {
        let tail = &words[words.len() - 2..];
        let after = |s: &Syllable| s.start > sung_until + 0.25;
        if letters(&format!("{}{}", tail[0].text, tail[1].text)) == "amen" && after(&tail[0]) {
            return tail[0].start;
        }
        if letters(&tail[1].text) == "amen" && after(&tail[1]) {
            return tail[1].start;
        }
    }
    score.total
}

fn by_number(score: &Score) -> Vec<&Verse> {
    let mut verses: Vec<&Verse> = score.verses.iter().collect();
    sort(&mut verses, |v| v.number as f64);
    verses
}

fn events(notes: &[Note]) -> Vec<Event> {
    let mut out: Vec<Event> = (notes.iter())
        .map(|&note| Event { note, strikes: true, onset: note.start, release: note.end() })
        .collect();
    sort(&mut out, |e| e.note.start);
    for i in 1..out.len() {
        let (prev, cur) = (out[i - 1], &mut out[i]);
        let joined = (cur.note.start - prev.note.end()).abs() <= BEAT_TOLERANCE;
        if !cur.note.articulated && cur.note.midi == prev.note.midi && joined {
            cur.strikes = false;
            cur.onset = prev.onset;
        }
    }
    let mut from = 0;
    while from < out.len() {
        let tied = out[from + 1..].iter().take_while(|e| !e.strikes).count();
        let held = &mut out[from..=from + tied];
        let release = held.iter().fold(0.0, |m: f64, e| m.max(e.note.end()));
        held.iter_mut().for_each(|e| e.release = release);
        from += tied + 1;
    }
    out
}

/// A song without notes, so that nothing needs to ask whether there is one.
impl Default for Timeline {
    fn default() -> Timeline {
        Timeline::new(Score::read(&crate::json::NULL))
    }
}

impl Timeline {
    pub fn new(score: Score) -> Timeline {
        let amen = amen_start(&score);
        let mut segments = vec![];
        let mut at = 0.0;
        if score.strophic && score.verses.len() > 1 {
            for (i, v) in by_number(&score).iter().enumerate() {
                let last = i + 1 == score.verses.len();
                let end = if last { score.total } else { amen.max(0.5) };
                let from = at + if i == 0 { 0.0 } else { VERSE_GAP };
                at = from + end.max(0.5);
                segments.push(Segment { verse: v.number, end, from, to: at });
            }
        } else {
            at = score.total.max(0.5);
            let verse = score.verses.first().map_or(1, |v| v.number);
            segments.push(Segment { verse, end: at, from: 0.0, to: at });
        }
        let read = |lines: &Lines| std::array::from_fn(|i| events(&lines[i]));
        let own = score.verse_music.iter().map(|m| read(&m.1));
        let music = std::iter::once(read(&score.lines)).chain(own).collect();
        Timeline { amen, segments, total: at, music, score }
    }

    /// Index in `music` of a verse's notes.
    pub fn music_of(&self, verse: i32) -> usize {
        // The last entry that names the verse wins.
        self.score.verse_music.iter().rposition(|m| m.0.contains(&verse)).map_or(0, |i| i + 1)
    }

    pub fn segment(&self, verse: i32) -> Segment {
        *self.segments.iter().find(|s| s.verse == verse).unwrap_or(&self.segments[0])
    }

    /// Beat and verse at a point of the performance.
    pub fn locate(&self, performed: f64, repeat: bool) -> (f64, i32) {
        let at = if repeat { performed.rem_euclid(self.total) } else { performed.clamp(0.0, self.total) };
        let seg = self.segments.iter().find(|s| at < s.to - 1e-6);
        let seg = seg.unwrap_or(&self.segments[self.segments.len() - 1]);
        ((at - seg.from).clamp(0.0, seg.end), seg.verse)
    }

    pub fn performed(&self, verse: i32, beat: f64) -> f64 {
        let seg = self.segment(verse);
        seg.from + beat.clamp(0.0, seg.end)
    }

    /// The pitch a voice sings at a beat, or the next one it will.
    pub fn pitch_at(&self, verse: i32, part: Part, beat: f64) -> Option<i32> {
        let notes = &self.music[self.music_of(verse)][part as usize];
        let now = notes.iter().find(|e| beat >= e.note.start - 1e-6 && beat < e.note.end() - 1e-6);
        let next = || notes.iter().find(|e| e.note.start >= beat - 1e-6);
        now.or_else(next).or(notes.first()).map(|e| e.note.midi)
    }

    pub fn clip_loop(&self, l: Option<Loop>) -> Option<Loop> {
        let l = l?;
        let (start, end) = (l.start.clamp(0.0, self.score.total), l.end.clamp(0.0, self.score.total));
        (end - start > 0.05).then_some(Loop { start, end, phrase: l.phrase })
    }

    /// The keys to press within one stretch of score, held no later than `ceil`.
    #[allow(clippy::too_many_arguments)]
    fn window(&self, music: usize, at: f64, from: f64, to: f64, ceil: f64, head: bool, held: bool, out: &mut Vec<Slice>) {
        if to - from <= 1e-6 {
            return;
        }
        for (line, events) in self.music[music].iter().enumerate() {
            for e in events {
                let (start, end) = (e.note.start, e.note.end());
                let beat = if start >= from - 1e-6 && start < to - 1e-6 {
                    let resumes = head && (start - from).abs() <= BEAT_TOLERANCE;
                    if !e.strikes && !resumes {
                        continue;
                    }
                    start
                } else if (head || held) && start < from - 1e-6 && end > from + 1e-6 {
                    from
                } else {
                    continue;
                };
                let len = e.release.min(ceil) - beat;
                if len > 1e-5 {
                    out.push(Slice { music, line, midi: e.note.midi, beat, len, at: at + (beat - from) });
                }
            }
        }
    }

    /// Keys to press in `[from, to)` beats after a start at `start`, going round `l`.
    pub fn loop_slices(&self, verse: i32, start: f64, from: f64, to: f64, l: Loop, held: bool) -> Vec<Slice> {
        let mut out = vec![];
        let music = self.music_of(verse);
        let len = l.end - l.start;
        let lead_in = (l.start - start).max(0.0);
        let mut at = from;
        if at < lead_in {
            let end = to.min(lead_in);
            self.window(music, at, start + at, start + end, l.end, false, held && at <= 1e-6, &mut out);
            at = end;
        }
        let offset = if start >= l.start && start < l.end { start - l.start } else { 0.0 };
        while at < to - 1e-7 {
            let pos = (offset + at - lead_in) % len;
            let take = (to - at).min(len - pos);
            let beat = l.start + pos;
            let head = pos.abs() <= 1e-6 && at > 1e-6;
            self.window(music, at, beat, beat + take, l.end, head, held && at <= 1e-6, &mut out);
            // Rounding can leave a step too small to move `at`.
            at += take.max(1e-9);
        }
        out
    }

    /// Keys to press in `[from, to)` beats after a start at `start` of the whole performance.
    pub fn song_slices(&self, start: f64, from: f64, to: f64, repeat: bool, held: bool) -> Vec<Slice> {
        let mut out = vec![];
        let mut at = from;
        while at < to - 1e-7 {
            let raw = start + at;
            if !repeat && raw >= self.total - 1e-6 {
                break;
            }
            let pos = if repeat { raw.rem_euclid(self.total) } else { raw.max(0.0) };
            let seg = self.segments.iter().find(|s| pos < s.to - 1e-6);
            let seg = seg.unwrap_or(&self.segments[self.segments.len() - 1]);
            if pos < seg.from - 1e-6 {
                at = to.min(at + seg.from - pos); // the rest between verses
                continue;
            }
            let beat = (pos - seg.from).max(0.0);
            let left = (seg.end - beat).max(0.0);
            if left <= 1e-6 {
                at += 1e-4;
                continue;
            }
            let take = (to - at).min(left);
            let head = beat <= 1e-6 && at > 1e-6;
            let music = self.music_of(seg.verse);
            self.window(music, at, beat, beat + take, seg.end, head, held && at <= 1e-6, &mut out);
            at += take;
        }
        out
    }
}

/// Score beat after `elapsed` beats from `start`, going round the loop.
pub fn beat_after(start: f64, elapsed: f64, total: f64, l: Option<Loop>) -> f64 {
    let elapsed = elapsed.max(0.0);
    let Some(l) = l.filter(|l| l.end > l.start) else {
        return total.min(start + elapsed);
    };
    let len = l.end - l.start;
    let lead_in = l.start - start;
    if elapsed < lead_in {
        return start + elapsed;
    }
    let offset = if start >= l.end { 0.0 } else { elapsed - lead_in };
    l.start + if start >= l.end { elapsed % len } else { offset % len }
}

pub fn is_downbeat(score: &Score, beat: f64) -> bool {
    let bar = score.bar as f64;
    if bar <= 0.0 {
        return true;
    }
    let pos = (beat - score.pickup).rem_euclid(bar);
    pos < BEAT_TOLERANCE || bar - pos < BEAT_TOLERANCE
}

/// The key note nearest to the singer's first note.
pub fn tonic_near(key: i32, midi: Option<i32>) -> i32 {
    let anchor = midi.unwrap_or(60);
    let base = anchor.div_euclid(12) * 12 + key.rem_euclid(12);
    let near = [base - 12, base, base + 12];
    near.into_iter().min_by_key(|m| (m - anchor).abs()).unwrap()
}
