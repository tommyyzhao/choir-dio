//! The tempo dial: turn it like a knob, or type the number.
use crate::score::round;
use std::f64::consts::{PI, TAU};

pub const MAX: i32 = 2000;
const PER_TURN: f64 = 60.0;
/// So close to the middle a pointer has no angle; dragging up and down turns the dial instead.
const HUB: f64 = 14.0;

/// Share of the ring that is lit. The square root leaves the slow tempos room.
pub fn arc(bpm: i32) -> f64 {
    (bpm.clamp(0, MAX) as f64 / MAX as f64).sqrt()
}

struct Grab {
    start: (f64, f64),
    y: f64,
    angle: Option<f64>,
    at: f64,
    /// It began on the number, so without a move it is a tap to type.
    on_number: bool,
    moved: bool,
    bpm: f64,
}

#[derive(Default)]
pub struct Dial {
    /// Degrees the knob has turned.
    pub angle: f64,
    /// The number being typed.
    pub typing: Option<String>,
    grab: Option<Grab>,
}

/// Fast turns count for more.
fn speedup(radians_per_sec: f64) -> f64 {
    match radians_per_sec {
        s if s <= 2.5 => 1.0,
        s if s <= 12.0 => 1.0 + ((s - 2.5) / 9.5).powi(2) * 5.0,
        s => 6.0 + ((s - 12.0) / 14.0).min(1.0) * 6.0,
    }
}

impl Dial {
    pub fn at(bpm: i32) -> Dial {
        Dial { angle: bpm as f64 / PER_TURN * 360.0, ..Dial::default() }
    }

    pub fn turning(&self) -> bool {
        self.grab.as_ref().is_some_and(|g| g.moved || !g.on_number)
    }

    /// The tempo was changed by something else: the knob turns along.
    pub fn follow(&mut self, by: i32) {
        self.angle += by as f64 / PER_TURN * 360.0;
    }

    /// `x`, `y` from the middle of the dial.
    pub fn down(&mut self, x: f64, y: f64, on_number: bool, at: f64, bpm: i32) {
        let angle = (x.hypot(y) >= HUB).then(|| y.atan2(x));
        self.grab = Some(Grab { start: (x, y), y, angle, at, on_number, moved: false, bpm: bpm as f64 });
    }

    /// The new tempo, if it changes.
    pub fn drag(&mut self, x: f64, y: f64, at: f64) -> Option<i32> {
        let g = self.grab.as_mut()?;
        if !g.moved && g.on_number && (x - g.start.0).hypot(y - g.start.1) < 6.0 {
            return None;
        }
        g.moved = true;
        let secs = ((at - g.at) / 1000.0).max(0.004);
        let mut turn = (g.y - y) * 0.03;
        let angle = (x.hypot(y) >= HUB).then(|| y.atan2(x));
        if let (Some(from), Some(to)) = (g.angle, angle) {
            turn = (to - from + PI).rem_euclid(TAU) - PI;
        }
        (g.angle, g.y, g.at) = (angle, y, at);
        if turn.abs() < 1e-5 {
            return None;
        }
        let wanted = turn / TAU * PER_TURN * speedup(turn.abs() / secs);
        let next = (g.bpm + wanted).clamp(0.0, MAX as f64);
        // At either end the knob stops with the number.
        self.angle += (turn * (next - g.bpm) / wanted).to_degrees();
        let before = round(std::mem::replace(&mut g.bpm, next));
        (round(next) != before).then_some(round(next) as i32)
    }

    /// Ends a drag. True if it was a tap on the number.
    pub fn up(&mut self) -> bool {
        self.grab.take().is_some_and(|g| g.on_number && !g.moved)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn turns_with_the_pointer_and_stops_at_zero() {
        let mut d = Dial::at(60);
        d.down(50.0, 0.0, false, 0.0, 60);
        // A slow quarter turn is a quarter of 60 beats.
        let mut bpm = 60;
        for i in 1..=90 {
            let a = (i as f64).to_radians();
            bpm = d.drag(50.0 * a.cos(), 50.0 * a.sin(), i as f64 * 20.0).unwrap_or(bpm);
        }
        assert_eq!(bpm, 75);
        assert!((d.angle - 450.0).abs() < 1e-6);
        assert!(!d.up());

        let mut d = Dial::at(1);
        d.down(50.0, 0.0, false, 0.0, 1);
        for i in 1..=90 {
            let a = -(i as f64).to_radians();
            bpm = d.drag(50.0 * a.cos(), 50.0 * a.sin(), i as f64 * 20.0).unwrap_or(bpm);
        }
        assert_eq!((bpm, d.angle.abs() < 1e-6), (0, true));
    }

    #[test]
    fn a_tap_on_the_number_types() {
        let mut d = Dial::at(90);
        d.down(2.0, 3.0, true, 0.0, 90);
        assert!(!d.turning() && d.drag(3.0, 4.0, 10.0).is_none() && d.up());
        d.down(2.0, 3.0, true, 0.0, 90);
        assert_eq!((d.drag(2.0, -40.0, 1000.0).is_some(), d.up()), (true, false));
    }
}
