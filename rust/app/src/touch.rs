//! What a player's hands add to a written note.
use crate::score::*;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Timbre {
    Piano,
    Organ,
}

#[derive(Debug, Default)]
pub struct Touch {
    /// Gentler hammer layer.
    pub soft: bool,
    pub gain: f64,
    /// Early (negative) or late against the beat, in seconds.
    pub onset: f64,
    /// Silence before the next note, in seconds; negative overlaps it.
    pub gap: f64,
}

const CENTRE: [i32; LINES] = [69, 62, 57, 48, 57];
const BASS: usize = Part::Bass as usize;

/// Hammer speed in m/s, and how long a pressed key takes to throw it (Goebl, Bresin & Galembo 2005).
fn hammer_speed(db: f64) -> f64 {
    1.5 * 10f64.powf(db / 21.8)
}
fn travel_ms(db: f64) -> f64 {
    89.41 * hammer_speed(db).powf(-0.5959)
}

/// Repeatable noise, mean 0, deviation 1, never past 3.5: a verse is played the same way each time.
fn noise(beat: f64, salt: u32) -> f64 {
    let mut sum = -2.0;
    let mut h = (round(beat * 96.0) as i64 as u32).wrapping_add(1).wrapping_mul(0x9e3779b1)
        ^ salt.wrapping_add(1).wrapping_mul(0x85ebca6b);
    for _ in 0..4 {
        h = (h ^ (h >> 15)).wrapping_mul(0x2c1b3c6d);
        h = (h ^ (h >> 12)).wrapping_mul(0x297a2d39);
        h ^= h >> 15;
        sum += h as f64 / 4294967296.0;
    }
    sum * 3f64.sqrt()
}

/// Loudness in dB from the phrase, the bar and the register: phrases swell, downbeats lean.
fn shape_db(score: &Score, line: usize, midi: i32, beat: f64) -> f64 {
    let arch = (score.phrases.iter())
        .find(|p| beat >= p.start - 1e-6 && beat < p.end - 1e-6)
        .map_or(0.0, |p| 2.0 * (beat - p.start) / (p.end - p.start) - 1.0);
    let bar = score.bar as f64;
    let free = !score.bar_starts.is_empty();
    let in_bar = if free {
        beat - score.bar_starts.iter().rev().find(|b| **b <= beat + 0.01).unwrap_or(&0.0)
    } else {
        beat - score.pickup - ((beat - score.pickup + 0.01) / bar).floor() * bar
    };
    let accent = if in_bar < 0.02 {
        1.2
    } else if free {
        0.0 // chant has no regular strong and weak beats
    } else if (in_bar - bar / 2.0).abs() < 0.02 {
        0.4
    } else if in_bar % score.units_per_beat() > 0.02 {
        -1.2
    } else {
        -0.5
    };
    1.5 - 3.5 * arch * arch + accent + 0.25 * (midi - CENTRE[line]) as f64
}

/// The melody sits above the bass, and the bass above the inner voices.
fn voicing_db(line: usize, lead: Part) -> f64 {
    if line == lead as usize {
        1.5
    } else if line == BASS {
        -3.0
    } else {
        -4.5
    }
}

/// No noise here: the recordings to download are chosen with it before playing.
pub fn plays_soft(score: &Score, line: usize, midi: i32, beat: f64, lead: Part) -> bool {
    hammer_speed(shape_db(score, line, midi, beat) + voicing_db(line, lead)) < 1.2
}

pub struct Written {
    pub line: usize,
    pub midi: i32,
    pub beat: f64,
    pub len: f64,
    /// Position in the whole performance, so verses differ from each other.
    pub performed: f64,
    /// The pitch this line plays directly afterwards, if there is no rest.
    pub next: Option<i32>,
    pub sec_per_beat: f64,
}

pub fn touch(score: &Score, timbre: Timbre, lead: Part, n: &Written) -> Touch {
    let organ = timbre == Timbre::Organ;
    let voice = b"SATBI"[n.line] as u32;
    let finger = noise(n.performed, voice);
    let shape = shape_db(score, n.line, n.midi, n.beat) + 0.8 * noise(n.performed, voice + 1000);
    let hammer = shape + voicing_db(n.line, lead);

    // The hand drifts slowly and quickly at once; the chord drifts together.
    let drift: f64 =
        [1, 2, 4, 8].iter().map(|&k| noise(((n.performed + 1e-6) / k as f64).floor(), k)).sum::<f64>() / 2.0;
    // Fingers land together, but a softer hammer needs longer to arrive.
    let late = if organ {
        9.0 * finger
    } else {
        let lead_db = shape + voicing_db(lead as usize, lead);
        (travel_ms(hammer) - travel_ms(lead_db)).min(30.0) + 4.0 * finger
    };

    let written = n.len * n.sec_per_beat;
    let end = n.beat + n.len;
    let gap = match n.next {
        None => 0.0,
        Some(_) if score.phrases.iter().any(|p| (p.end - end).abs() < 0.02) => (written * 0.3).min(0.32),
        Some(next) if next == n.midi => (written * 0.25).min(if organ { 0.11 } else { 0.08 }),
        Some(_) if organ => (written * 0.25).min(0.045 + 0.015 * finger),
        Some(_) => -0.02,
    };
    // The mixer already sets the balance between voices, so only the shape reaches the level.
    let bass = if n.line == BASS && lead != Part::Bass { 1.0 } else { 0.0 };
    Touch {
        soft: plays_soft(score, n.line, n.midi, n.beat, lead),
        gain: if organ { 1.0 } else { 10f64.powf((shape + bass) / 20.0) },
        onset: (6.0 * drift + late) / 1000.0,
        gap,
    }
}
