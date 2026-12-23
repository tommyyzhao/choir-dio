//! What a run was worth, and what to try next.
use crate::json::Json;
use crate::player::Mode;
use crate::score::*;
use crate::small::{sort, Decimal};

/// One graded moment of singing, about 50 a second.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Sample {
    pub beat: f64,
    pub midi: i32,
    pub hz: Option<f64>,
    pub confidence: f64,
    pub phrase: i32,
    /// 0 close to a change of note, which is not graded.
    pub ms_since_onset: f64,
    pub echo: bool,
}

impl Sample {
    fn settled(&self) -> bool {
        self.ms_since_onset >= ONSET_GRACE_MS
    }
    /// How far off a clear, settled voice is.
    fn off(&self) -> Option<f64> {
        let clear = self.settled() && self.confidence >= 0.5 && !self.echo;
        self.hz.filter(|hz| clear && (50.0..=1800.0).contains(hz)).map(|hz| cents(hz, self.midi))
    }
    fn hit(&self) -> bool {
        self.off().is_some_and(|c| c.abs() <= POCKET_CENTS)
    }
}

fn tenths(v: f64) -> f64 {
    round_to(v, 10.0)
}

fn share(part: usize, of: usize) -> f64 {
    if of == 0 {
        0.0
    } else {
        part as f64 / of as f64
    }
}

/// Safari before 18.4 never reports output latency, so a Bluetooth singer's samples all land late.
/// There, and only there, shift the whole take by the delay that fits the score best.
pub fn align(samples: Vec<Sample>, score: &Score, part: Part, units_per_min: f64) -> Vec<Sample> {
    // ponytail: samples do not say which verse they are from, so a song whose verses differ in notes stays as heard.
    if !score.verse_music.is_empty() {
        return samples;
    }
    let per_ms = units_per_min / 60_000.0;
    let mut best = (-1.0, vec![]);
    for late in (0..=240).step_by(30).map(f64::from) {
        let shift = |s: &Sample| {
            let beat = s.beat - late * per_ms;
            let note = score.notes(part).iter().find(|n| beat >= n.start && beat < n.end())?;
            let since = (beat - note.start) / per_ms;
            let settled = since.min((note.end() - beat) / per_ms) >= ONSET_GRACE_MS;
            let ms_since_onset = if settled { since } else { 0.0 };
            Some(Sample { beat, midi: note.midi, phrase: note.phrase, ms_since_onset, ..*s })
        };
        let moved: Vec<Sample> = samples.iter().filter_map(shift).collect();
        let heard = |s: &&Sample| s.settled() && s.hz.is_some_and(|h| h != 0.0) && !s.echo;
        let near = |s: &&Sample| cents(s.hz.unwrap(), s.midi).abs() <= POCKET_CENTS;
        let graded = moved.iter().filter(heard).count();
        let hits = moved.iter().filter(heard).filter(near).count();
        // Prefer the smaller delay when two fit about equally.
        let fit = if graded > 0 { share(hits, graded) - late * 0.0001 } else { -1.0 };
        if fit > best.0 {
            best = (fit, moved);
        }
    }
    if best.0 < 0.0 {
        samples
    } else {
        best.1
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct PhraseScore {
    pub phrase: i32,
    pub section: Option<String>,
    pub accuracy: f64,
    pub voiced: usize,
    pub hits: usize,
    pub mean_cents: f64,
}

impl PhraseScore {
    /// As the server's `PhraseScore`.
    pub fn json(&self) -> Json {
        obj! {
            "phrase_index": self.phrase, "section_name": self.section.clone(), "accuracy_pct": self.accuracy,
            "voiced_frames": self.voiced, "in_pocket_frames": self.hits, "mean_abs_cents": self.mean_cents,
        }
    }
}

pub fn by_phrase(samples: &[Sample], score: &Score) -> Vec<PhraseScore> {
    (score.phrases.iter())
        .map(|p| {
            let off: Vec<f64> = (samples.iter().filter(|s| s.phrase == p.index))
                .filter_map(|s| s.off().map(f64::abs))
                .collect();
            let hits = off.iter().filter(|c| **c <= POCKET_CENTS).count();
            PhraseScore {
                phrase: p.index,
                section: p.section.clone(),
                accuracy: tenths((hits * 100) as f64 / off.len().max(1) as f64),
                voiced: off.len(),
                hits,
                mean_cents: tenths(off.iter().sum::<f64>() / off.len().max(1) as f64),
            }
        })
        .collect()
}

pub fn weakest(scores: &[PhraseScore]) -> Option<&PhraseScore> {
    let worse = |a: &&PhraseScore, b: &&PhraseScore| {
        a.accuracy.total_cmp(&b.accuracy).then(b.mean_cents.total_cmp(&a.mean_cents))
    };
    scores.iter().filter(|s| s.voiced > 0).min_by(worse)
}

/// The part of the notes, by length, that some clear sample touches.
fn notes_sung(samples: &[&Sample], notes: &[&Note]) -> f64 {
    const EPS: f64 = 1e-3;
    let mut notes: Vec<&Note> = notes.to_vec();
    sort(&mut notes, |n| n.start);
    let mut sung = vec![false; notes.len()];
    for s in samples {
        let last = notes.partition_point(|n| n.start - EPS <= s.beat);
        let near = (last.saturating_sub(3)..last).rev().find(|&i| s.beat < notes[i].end());
        let hit = near.or_else(|| last.checked_sub(1).filter(|&i| s.beat <= notes[i].end() + EPS));
        if let Some(i) = hit {
            sung[i] = true;
        }
    }
    let total: f64 = notes.iter().map(|n| n.len).sum();
    let covered: f64 = notes.iter().zip(&sung).filter(|(_, s)| **s).map(|(n, _)| n.len).sum();
    if total > 0.0 {
        covered / total
    } else {
        0.0
    }
}

/// How much was sung, 0 to 1: of the time in notes, and of the notes themselves, whichever is less.
/// Silence lowers the first and skipping ahead the second.
pub fn coverage(samples: &[Sample], notes: &[Note], phrase: Option<i32>) -> f64 {
    let here = |p: i32| phrase.is_none_or(|q| p == q);
    let settled: Vec<&Sample> = samples.iter().filter(|s| s.settled() && here(s.phrase)).collect();
    let voiced: Vec<&Sample> = settled.iter().copied().filter(|s| s.off().is_some()).collect();
    let notes: Vec<&Note> = notes.iter().filter(|n| n.len > 0.0 && here(n.phrase)).collect();
    let mut ratio = share(voiced.len(), settled.len());
    if !notes.is_empty() {
        ratio = ratio.min(notes_sung(&voiced, &notes));
    }
    round_to(ratio.clamp(0.0, 1.0), 1000.0)
}

/// Longest time in tune without a break. Changes of note bridge it; silence, wrong notes,
/// a new verse or a rest of half a second end it.
pub fn longest_streak(samples: &[Sample], sec_per_beat: f64) -> f64 {
    let (mut best, mut from, mut last) = (0.0f64, None, None);
    for s in samples {
        if last.is_some_and(|l| s.beat - l < -0.05 || (s.beat - l) * sec_per_beat > 0.5) {
            from = None;
        }
        last = Some(s.beat);
        if !s.settled() {
            continue;
        }
        if s.hit() {
            best = best.max((s.beat - *from.get_or_insert(s.beat)) * sec_per_beat);
        } else {
            from = None;
        }
    }
    tenths(best)
}

/// At most one plain tip.
pub fn tip(samples: &[Sample], notes: &[Note], streak: f64) -> Option<String> {
    let off: Vec<(i32, f64)> = samples.iter().filter_map(|s| s.off().map(|c| (s.midi, c))).collect();
    let top = notes.iter().map(|n| n.midi).max().or(off.iter().map(|o| o.0).max()).unwrap_or(0);
    let mean = |keep: &dyn Fn(i32) -> bool| {
        let kept: Vec<f64> = off.iter().filter(|o| keep(o.0)).map(|o| o.1).collect();
        (kept.len(), kept.iter().sum::<f64>() / kept.len().max(1) as f64)
    };
    let say = |bias: f64, wher: &str| {
        let way = if bias < 0.0 { "flat" } else { "sharp" };
        Some(format!("You tend to sing ~{}¢ {way} {wher}", round(bias.abs())))
    };
    let (high_n, high) = mean(&|m| m >= top - 4);
    let (rest_n, rest) = mean(&|m| m < top - 4);
    let (all_n, all) = mean(&|_| true);
    if high_n >= 20 && rest_n > 0 && high.abs() >= 10.0 && high.abs() - rest.abs() >= 6.0 {
        return say(high, "on high notes");
    }
    if all_n >= 60 && all.abs() >= 10.0 {
        return say(all, "overall");
    }
    (streak >= 3.0).then(|| format!("Longest in-tune streak: {}s", Decimal(streak, 1, false)))
}

/// What to do after a run.
#[derive(Clone, Debug, PartialEq, Default)]
pub struct Step {
    pub label: String,
    pub detail: Option<&'static str>,
    pub phrase: Option<i32>,
    pub mode: Option<Mode>,
    pub tempo: Option<f64>,
    /// The next song of the service.
    pub song: Option<String>,
}

pub struct Setting<'a> {
    pub mode: Mode,
    pub tempo: f64,
    pub looped: bool,
    /// Slug and title of the next song of the service.
    pub next: Option<(&'a str, &'a str)>,
}

fn next_step(accuracy: f64, covered: bool, tier: i32, scores: &[PhraseScore], with: &Setting) -> Step {
    let step = |label: &str, detail| Step { label: label.into(), detail, ..Step::default() };
    if let Some(weak) = weakest(scores).filter(|w| w.accuracy < 60.0) {
        let slow = with.tempo > 0.85;
        let guide = with.mode == Mode::Off;
        return Step {
            label: format!("Practice Phrase {}", weak.phrase + 1),
            detail: match (slow, guide) {
                (true, true) => Some("Ease to 85% speed with Lead guide"),
                (true, false) => Some("Slow down to 85% speed"),
                (false, true) => Some("Switch to Lead guide"),
                _ => None,
            },
            phrase: Some(weak.phrase),
            mode: guide.then_some(Mode::Lead),
            tempo: slow.then_some(0.85),
            song: None,
        };
    }
    let good = accuracy >= 80.0 && covered;
    let to = |mode, s: Step| Step { mode: Some(mode), ..s };
    match with.mode {
        Mode::Solo if good => return to(Mode::Lead, step("Try Lead Mode", Some("Bring in the other parts softly"))),
        Mode::Lead if good => return to(Mode::Blend, step("Try Blend Mode", Some("Sing with all four parts equal"))),
        _ => {}
    }
    if good && with.tempo < 0.95 {
        return Step { tempo: Some(1.0), ..step("Try Full Speed", Some("Step up to 100% tempo")) };
    }
    if let (true, Some((slug, _))) = (tier >= 3, with.next) {
        return Step { song: Some(slug.into()), ..step("Next Sunday Song", None) };
    }
    if accuracy >= 85.0 && covered && with.mode == Mode::Blend {
        return to(Mode::Off, step("Try Acapella", Some("Mute your part to aim for Mastered")));
    }
    step("Sing Again", (!covered).then_some("Sing more of the song to earn a medal"))
}

#[derive(Clone, Debug, PartialEq)]
pub struct Run {
    pub scores: Vec<PhraseScore>,
    pub voiced: usize,
    pub accuracy: f64,
    pub coverage: f64,
    /// Enough was sung to count.
    pub covered: bool,
    /// 0 nothing, 1 played, 2 silver, 3 gold, 4 mastered.
    pub tier: i32,
    pub golden: Vec<i32>,
    pub streak: f64,
    pub tip: Option<String>,
    pub next: Step,
}

pub fn grade(samples: &[Sample], score: &Score, part: Part, with: &Setting) -> Run {
    let scores = by_phrase(samples, score);
    let notes = score.notes(part);
    let sum = |f: fn(&PhraseScore) -> usize| scores.iter().map(f).sum::<usize>();
    let (voiced, hits) = (sum(|s| s.voiced), sum(|s| s.hits));
    let accuracy = tenths((hits * 100) as f64 / voiced.max(1) as f64);
    let ratio = coverage(samples, notes, None);
    let covered = ratio >= 0.5;
    let solid = scores.iter().all(|s| s.voiced == 0 || s.accuracy >= 75.0);
    let tier = if !covered || voiced == 0 {
        0
    } else if !with.looped && with.mode == Mode::Off && with.tempo >= 0.99 && accuracy >= 90.0 && solid {
        4
    } else if !with.looped && matches!(with.mode, Mode::Blend | Mode::Off) && with.tempo >= 0.9 && accuracy >= 80.0 {
        3
    } else if accuracy >= 70.0 {
        2
    } else {
        1
    };
    let gold = |s: &&PhraseScore| {
        s.accuracy >= 85.0 && s.voiced >= 8 && coverage(samples, notes, Some(s.phrase)) >= 0.7
    };
    let mut golden: Vec<i32> = scores.iter().filter(gold).map(|s| s.phrase).collect();
    sort(&mut golden, |p| *p as f64);
    let units = score.units_per_min(with.tempo);
    let streak = if units > 0.0 { longest_streak(samples, 60.0 / units) } else { 0.0 };
    Run {
        voiced,
        accuracy,
        coverage: ratio,
        covered,
        tier,
        golden,
        streak,
        tip: tip(samples, notes, streak),
        next: next_step(accuracy, covered, tier, &scores, with),
        scores,
    }
}
