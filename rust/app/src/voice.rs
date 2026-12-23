//! From raw pitch readings to what the singer sees: steady, matched to the note, and theirs.
use crate::player::Target;
use crate::score::*;
use crate::small::sort;

/// One reading of the microphone, about 190 a second.
#[derive(Clone, Copy, Debug)]
pub struct Reading {
    pub hz: Option<f64>,
    pub confidence: f64,
    pub rms: f64,
    /// Level of the speakers' sound that was taken out of the microphone, if known.
    pub echo: Option<f64>,
    /// Audio time at the middle of the analysed window.
    pub at: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub enum Zone {
    #[default]
    Uncertain,
    Pocket,
    Drift,
    Off,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Frame {
    pub at: f64,
    pub beat: f64,
    pub hz: Option<f64>,
    pub midi: Option<f64>,
    pub confidence: f64,
    pub rms: f64,
    pub target: Option<i32>,
    pub cents: Option<f64>,
    pub zone: Zone,
    pub grace: bool,
    /// Probably the speakers, not the singer.
    pub echo: bool,
    pub phrase: Option<i32>,
}

/// Averages vibrato away on held notes, and jumps at once on a new note.
#[derive(Default)]
struct Smoother {
    /// Time and pitch of the last readings, newest last.
    recent: Vec<(f64, f64)>,
    level: Option<f64>,
    last: Option<f64>,
    jumps: u32,
}

const SMOOTH_SEC: f64 = 0.065;
const SMOOTH_READINGS: usize = 16;

impl Smoother {
    fn push(&mut self, hz: Option<f64>, at: f64, sure_step: bool) -> Option<f64> {
        if self.last.is_some_and(|t| at - t > 0.14) {
            *self = Smoother::default();
        }
        let raw = hz_to_midi(hz?);
        let dt = self.last.map_or(0.016, |t| (at - t).max(0.004));
        self.last = Some(at);
        if self.level.is_some_and(|l| (raw - l).abs() > 0.85) {
            self.jumps += 1;
            if self.jumps >= 2 || sure_step {
                self.recent.clear();
                self.level = Some(raw);
                self.jumps = 0;
            }
        } else {
            self.jumps = 0;
        }
        if self.recent.len() == SMOOTH_READINGS {
            self.recent.remove(0);
        }
        self.recent.push((at, raw));
        let mut near: Vec<f64> =
            self.recent.iter().filter(|r| r.0 >= at - SMOOTH_SEC).map(|r| r.1).collect();
        sort(&mut near, |v| *v);
        let mid = near.len() / 2;
        let median = if near.len() % 2 == 1 { near[mid] } else { (near[mid - 1] + near[mid]) / 2.0 };
        let level = match self.level {
            None => median,
            Some(l) if self.jumps > 0 => l,
            Some(l) => l + (1.0 - (-dt / (SMOOTH_SEC * 0.45)).exp()) * (median - l),
        };
        self.level = Some(level);
        Some(midi_to_hz(level))
    }
}

/// What is left of a voice must be this much of the echo taken out, or it is only its remains.
const ECHO_LEFT: f64 = 0.5;

/// The speakers, not the singer: the pitch of a note that sounds, no louder than the speakers' own.
fn is_echo(hz: Option<f64>, r: &Reading, t: &Target) -> bool {
    let Some(hz) = hz.filter(|_| t.level > 0.05) else { return false };
    if let Some(echo) = r.echo {
        return r.rms < echo * ECHO_LEFT;
    }
    let floor = (0.009 + t.level * 0.026) * 0.28; // a guess
    let from = |midi: i32| cents(hz, midi).abs();
    let near = |cents: f64, own: bool| {
        t.sounding.iter().any(|&m| (own || Some(m) != t.midi) && from(m) <= cents)
    };
    let off_own = t.level >= 0.22 && t.midi.is_none_or(|m| from(m) > 55.0);
    (near(35.0, true) && r.rms < floor) || (off_own && near(32.0, false) && r.rms < floor * 1.45)
}

#[derive(Default)]
pub struct Voice {
    smoother: Smoother,
    last_at: Option<f64>,
    echo_ms: f64,
    /// The speakers keep drowning the singer: headphones would help.
    pub wants_headphones: bool,
    last_voice: Option<f64>,
    accepted: f64,
    raw: f64,
    run: u32,
    hum: (f64, f64, f64),
}

impl Voice {
    pub fn reset(&mut self) {
        *self = Voice::default();
    }

    /// Whether a reading is a voice yet. Noise rarely holds one pitch for several readings.
    fn admit(&mut self, r: &Reading) -> Option<f64> {
        let Some(hz) = r.hz else {
            self.run = 0;
            return None;
        };
        let near = hz / self.raw;
        self.run = if near > 0.944 && near < 1.059 { self.run + 1 } else { 1 };
        self.raw = hz;
        let quiet_for = self.last_voice.map_or(f64::INFINITY, |t| r.at - t);
        let cold = quiet_for > 0.09;
        let weak = hz < 180.0 && r.confidence < 0.86 && r.rms < 0.03;
        let jump = if self.accepted > 0.0 { (hz / self.accepted).log2().abs() } else { f64::INFINITY };
        let needed = if weak && cold {
            10 // low, weakly periodic noise can pass three overlapping windows
        } else if quiet_for < 0.15 && (jump - 1.0).abs() < 0.09 {
            16 // an octave slip
        } else if !cold && jump > 0.07 && jump < 0.62 && r.confidence > 0.9 {
            2
        } else {
            3
        };
        // Mains hum is quiet and perfectly still. Any movement releases it.
        let (hum_hz, hum_rms, since) = self.hum;
        let moved = (hz - hum_hz).abs() > 0.06 || (r.rms - hum_rms).abs() > 0.06 * hum_rms;
        if self.run == 1 || moved {
            self.hum = (hz, r.rms, r.at);
        }
        let hum = r.rms < 0.02
            && !moved
            && (cold || r.at - since > 0.45)
            && [60.0, 100.0, 120.0].iter().any(|h| (hz - h).abs() < 0.25);
        if self.run < needed || hum {
            return None;
        }
        self.last_voice = Some(r.at);
        self.accepted = hz;
        Some(hz)
    }

    pub fn hear(&mut self, r: &Reading, beat: f64, t: &Target) -> Frame {
        let dt = self.last_at.map_or(16.0, |l| ((r.at - l) * 1000.0).max(0.0));
        self.last_at = Some(r.at);
        let voice = self.admit(r);
        let hz = self.smoother.push(voice, r.at, self.run == 2 && r.confidence > 0.9);
        let echo = is_echo(hz, r, t);
        if echo {
            self.echo_ms = (self.echo_ms + dt).min(3000.0);
            self.wants_headphones |= self.echo_ms >= 950.0;
        } else if hz.is_some() {
            self.echo_ms = (self.echo_ms - dt * 1.5).max(0.0);
        }

        let until_end = t.ms_until_end.unwrap_or(f64::INFINITY);
        let mut target = t.midi;
        let mut off = hz.zip(target).map(|(hz, m)| cents(hz, m));
        // Early entrances and late releases may still match the neighbouring note.
        if let (Some(hz), Some(o), Some(beside)) = (hz, off, t.neighbour) {
            let near = cents(hz, beside);
            let changing = t.ms_since_onset <= 110.0 || until_end <= 110.0;
            if changing && o.abs() > POCKET_CENTS && near.abs() <= POCKET_CENTS {
                (off, target) = (Some(near), Some(beside));
            }
        }
        Frame {
            at: r.at,
            beat,
            hz,
            midi: hz.map(hz_to_midi),
            confidence: if hz.is_some() { r.confidence } else { 0.0 },
            rms: r.rms,
            target,
            cents: off,
            zone: match off.map(f64::abs) {
                Some(o) if echo || !o.is_finite() => Zone::Uncertain,
                Some(o) if o <= POCKET_CENTS => Zone::Pocket,
                Some(o) if o <= DRIFT_CENTS => Zone::Drift,
                Some(_) => Zone::Off,
                None => Zone::Uncertain,
            },
            grace: t.midi.is_some() && (t.ms_since_onset < ONSET_GRACE_MS || until_end < 75.0),
            echo,
            phrase: t.phrase,
        }
    }
}

/// Relates the clocks of two audio contexts, for microphones the playback context cannot open.
#[derive(Default)]
pub struct CaptureClock {
    offset: Option<f64>,
    last: f64,
}

impl CaptureClock {
    pub fn map(&mut self, at: f64, capture_now: f64, play_now: f64) -> f64 {
        let seen = play_now - capture_now;
        match &mut self.offset {
            Some(o) if (seen - *o).abs() <= 0.05 => *o += (seen - *o) * 0.02,
            o => (*o, self.last) = (Some(seen), -1.0),
        }
        self.last = self.last.max(at + self.offset.unwrap_or(0.0));
        self.last
    }
}

/// Song time that a sound at the microphone belongs to. The browser does not tell the input's own
/// delay, so 45 ms is allowed for it and the smoothing.
pub fn sung_at(at: f64, output_latency: f64) -> f64 {
    at - output_latency - 0.045
}
