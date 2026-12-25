//! Takes the accompaniment out of the microphone. The page knows exactly what it plays, so an
//! adaptive filter can learn the way from the speakers to the microphone and subtract the result.
//! Only pitch detection hears this; what comes out of the speakers is never touched.
//!
//! Partitioned block filter in the frequency domain at a quarter of the rate (Soo & Pang 1990).
//! A singer sings the very notes being played, so a quick filter would soon take the singer out too.
//! This one learns fast only while nobody sings: in the count-in, in rests, and when the pitch is
//! steadier than any voice. Otherwise it averages over seconds: the speakers always answer the same
//! way, and a voice never does.

const N: usize = 64;
const SIZE: usize = 2 * N;
const BINS: usize = N + 1;
/// `BINS`, up to whole vectors.
const WIDE: usize = BINS.next_multiple_of(4);
/// 48 blocks of 5.3 ms: the browser's delay, the air and the room.
const PARTS: usize = 48;
/// Low-pass for both ways through the lower rate. Together they delay by `TAPS - 1` samples.
const TAPS: usize = 33;
const UP: usize = TAPS / 4 + 1;

/// How far each block corrects the filter, in quiet and under a voice.
const FAST: f32 = 0.4;
const SLOW: f32 = 0.003;

/// Real and imaginary parts apart, for vector instructions.
type Spectrum = [[f32; WIDE]; 2];
const EMPTY: Spectrum = [[0.0; WIDE]; 2];

pub struct Echo {
    low: [f32; TAPS],
    /// The same filter for the way back up: for each low sample, its part in four high ones.
    up: [[f32; 4]; UP],
    /// Cosines and sines for each step of the transform, one after the other.
    twiddle: [[f32; SIZE]; 2],
    order: [u8; SIZE],
    /// The end of the last block, and this one.
    mic_in: [f32; TAPS - 1 + 128],
    ref_in: [f32; TAPS - 1 + 128],
    late: [f32; UP - 1 + 32],
    /// The block being filled, all at the lower rate; `expect` is already complete.
    fill: usize,
    mic: [f32; N],
    expect: [f32; N],
    played: [f32; SIZE],
    history: [Spectrum; PARTS],
    newest: usize,
    path: [Spectrum; PARTS],
    share: [f32; PARTS],
    tidy: usize,
    /// Nobody should be singing, by the score.
    pub quiet: bool,
    /// The pitch is steadier than a voice.
    pub steady: bool,
    /// Energy over the last quiet seconds: the microphone, what is left of it, and the count.
    seen: [f32; 3],
    /// Mean square of the echo taken out.
    rest: f32,
    /// Over the last quarter second: how much of the expected echo the microphone really has, and all of it.
    found: [f32; 2],
}

fn dot(a: &[f32], b: &[f32; TAPS]) -> f32 {
    let mut sum = [0.0; 4];
    for (a, b) in a.chunks_exact(4).zip(b.chunks_exact(4)) {
        for i in 0..4 {
            sum[i] += a[i] * b[i];
        }
    }
    sum.iter().sum::<f32>() + a[TAPS - 1] * b[TAPS - 1]
}

/// Puts `next` behind the end of what was there.
fn follow(line: &mut [f32], next: &[f32]) {
    line.copy_within(next.len().., 0);
    let start = line.len() - next.len();
    line[start..].copy_from_slice(next);
}

impl Echo {
    pub const fn new() -> Echo {
        Echo {
            low: [0.0; TAPS],
            up: [[0.0; 4]; UP],
            twiddle: [[0.0; SIZE]; 2],
            order: [0; SIZE],
            mic_in: [0.0; TAPS - 1 + 128],
            ref_in: [0.0; TAPS - 1 + 128],
            late: [0.0; UP - 1 + 32],
            fill: 0,
            mic: [0.0; N],
            expect: [0.0; N],
            played: [0.0; SIZE],
            history: [EMPTY; PARTS],
            newest: 0,
            path: [EMPTY; PARTS],
            share: [0.0; PARTS],
            tidy: 0,
            quiet: false,
            steady: false,
            seen: [0.0; 3],
            rest: 0.0,
            found: [0.0; 2],
        }
    }

    pub fn prepare(&mut self) {
        self.share = [1.0 / PARTS as f32; PARTS];
        let pi = std::f64::consts::PI;
        let tap = |i: usize| {
            let t = i as f64 - (TAPS / 2) as f64;
            let sinc = if t == 0.0 { 1.0 } else { (pi * t / 4.4).sin() / (pi * t / 4.4) };
            sinc * (0.5 + 0.5 * (pi * t / (TAPS / 2 + 1) as f64).cos())
        };
        let sum: f64 = (0..TAPS).map(tap).sum();
        self.low = std::array::from_fn(|i| (tap(i) / sum) as f32);
        self.up = std::array::from_fn(|m| std::array::from_fn(|r| (4 * m).checked_sub(r).map_or(0.0, |t| self.low[t])));
        for half in (0..SIZE.trailing_zeros()).map(|b| 1 << b) {
            for k in 0..half {
                let (s, c) = (-pi * k as f64 / half as f64).sin_cos();
                (self.twiddle[0][half - 1 + k], self.twiddle[1][half - 1 + k]) = (c as f32, s as f32);
            }
        }
        self.order = std::array::from_fn(|i| (i as u8).reverse_bits() >> (8 - SIZE.trailing_zeros()));
    }

    /// With headphones nothing is worth taking out, and the microphone stays as it is. And a tone
    /// hummed through the count-in passes for the speakers, until a tune plays that nobody hears.
    fn helps(&self) -> bool {
        self.seen[1] < 0.5 * self.seen[0] && self.found[0] > 0.5 * self.found[1]
    }

    /// Level of the echo that is taken out, 0 if the speakers do not reach the microphone, or
    /// nothing if that is not known.
    pub fn level(&self) -> Option<f64> {
        let silent = self.seen[2] > 40.0 && self.seen[0] < 0.003 * 0.003 * self.seen[2];
        (self.helps() || silent).then(|| (self.rest as f64).sqrt())
    }

    /// Replaces 128 microphone samples by what they are without the echo of `played`.
    pub fn take_out(&mut self, mic: &mut [f32; 128], played: &[f32; 128]) {
        let gain = if self.helps() { 4.0 } else { 0.0 };
        follow(&mut self.mic_in, mic);
        follow(&mut self.ref_in, played);
        for i in 0..32 {
            self.mic[self.fill + i] = dot(&self.mic_in[4 * i..][..TAPS], &self.low);
            self.played[N + self.fill + i] = dot(&self.ref_in[4 * i..][..TAPS], &self.low);
        }
        let expect: [f32; 32] = std::array::from_fn(|i| self.expect[self.fill + i] * gain);
        follow(&mut self.late, &expect);
        for i in 0..32 {
            let mut echo = [0.0; 4];
            for (late, up) in self.late[i..][..UP].iter().zip(&self.up) {
                for r in 0..4 {
                    echo[r] += late * up[r];
                }
            }
            for r in 0..4 {
                mic[4 * i + r] = self.mic_in[4 * i + r] - echo[r];
            }
        }
        self.fill = (self.fill + 32) % N;
        if self.fill == 0 {
            self.block();
        }
    }

    fn block(&mut self) {
        let left: [f32; N] = std::array::from_fn(|i| self.mic[i] - self.expect[i]);
        let mean = |a: &[f32]| a.iter().map(|x| x * x).sum::<f32>() / N as f32;
        let both = self.mic.iter().zip(&self.expect).map(|(m, e)| m * e).sum::<f32>() / N as f32;
        for (found, now) in self.found.iter_mut().zip([both, mean(&self.expect)]) {
            *found = *found * 0.98 + now;
        }
        if mean(&self.played[..N]) > 1e-8 {
            self.learn(&left, if self.quiet || self.steady { FAST } else { SLOW });
            if self.quiet {
                for (seen, now) in self.seen.iter_mut().zip([mean(&self.mic), mean(&left), 1.0]) {
                    *seen = *seen * 0.998 + now;
                }
            }
        }
        let echo = if self.helps() { mean(&self.expect) } else { 0.0 };
        self.rest += (echo - self.rest) * 0.2;

        // Now the block just played becomes the newest, and gives the echo of the next block.
        self.newest = (self.newest + PARTS - 1) % PARTS;
        self.history[self.newest] = self.spectrum(|i| self.played[i]);
        self.played.copy_within(N.., 0);
        let mut out = EMPTY;
        for (p, w) in self.path.iter().enumerate() {
            let x = &self.history[(self.newest + p) % PARTS];
            let ([xr, xi], [wr, wi], [or, oi]) = (x, w, &mut out);
            for k in 0..WIDE {
                or[k] += xr[k] * wr[k] - xi[k] * wi[k];
                oi[k] += xr[k] * wi[k] + xi[k] * wr[k];
            }
        }
        let wave = self.wave(&out);
        self.expect.copy_from_slice(&wave[N..]);
    }

    fn learn(&mut self, left: &[f32; N], step: f32) {
        let [er, ei] = self.spectrum(|i| if i < N { 0.0 } else { left[i - N] });
        let mut power = [1e-6f32; WIDE];
        for (p, share) in self.share.iter().enumerate() {
            let [xr, xi] = &self.history[(self.newest + p) % PARTS];
            for k in 0..WIDE {
                power[k] += share * (xr[k] * xr[k] + xi[k] * xi[k]);
            }
        }
        let steps = power.map(|p| step / p);
        for (p, [wr, wi]) in self.path.iter_mut().enumerate() {
            let [xr, xi] = &self.history[(self.newest + p) % PARTS];
            for k in 0..WIDE {
                let g = steps[k] * self.share[p];
                wr[k] += g * (xr[k] * er[k] + xi[k] * ei[k]);
                wi[k] += g * (xr[k] * ei[k] - xi[k] * er[k]);
            }
        }
        // Each part may only answer within its own block. One part a block is enough.
        self.tidy = (self.tidy + 1) % PARTS;
        for p in [0, self.tidy] {
            let wave = self.wave(&self.path[p]);
            self.path[p] = self.spectrum(|i| if i < N { wave[i] } else { 0.0 });
        }
        // Parts that carry more of the echo learn faster.
        let size: [f32; PARTS] = std::array::from_fn(|p| energy(&self.path[p]).sqrt());
        let top = size.iter().fold(1e-6f32, |m, s| m.max(*s));
        let total: f32 = size.iter().map(|s| s + 0.1 * top).sum();
        self.share = std::array::from_fn(|p| 0.99 * (size[p] + 0.1 * top) / total);
    }

    fn spectrum(&self, x: impl Fn(usize) -> f32) -> Spectrum {
        let z = self.fft([std::array::from_fn(|i| x(self.order[i] as usize)), [0.0; SIZE]]);
        z.map(|z| std::array::from_fn(|k| if k < BINS { z[k] } else { 0.0 }))
    }

    fn wave(&self, [re, im]: &Spectrum) -> [f32; SIZE] {
        // Forward transform of the conjugate: the inverse, as the result is real.
        let mut z = [[0.0; SIZE]; 2];
        for (i, k) in self.order.iter().map(|k| *k as usize).enumerate() {
            (z[0][i], z[1][i]) = if k < BINS { (re[k], -im[k]) } else { (re[SIZE - k], im[SIZE - k]) };
        }
        self.fft(z)[0].map(|x| x / SIZE as f32)
    }

    /// Takes its input in the order of `self.order`.
    fn fft(&self, [mut re, mut im]: [[f32; SIZE]; 2]) -> [[f32; SIZE]; 2] {
        let mut half = 1;
        while half < SIZE {
            let (cos, sin) = (&self.twiddle[0][half - 1..][..half], &self.twiddle[1][half - 1..][..half]);
            for (re, im) in re.chunks_exact_mut(2 * half).zip(im.chunks_exact_mut(2 * half)) {
                let ((ar, br), (ai, bi)) = (re.split_at_mut(half), im.split_at_mut(half));
                for k in 0..half {
                    let (tr, ti) = (br[k] * cos[k] - bi[k] * sin[k], br[k] * sin[k] + bi[k] * cos[k]);
                    (br[k], bi[k]) = (ar[k] - tr, ai[k] - ti);
                    (ar[k], ai[k]) = (ar[k] + tr, ai[k] + ti);
                }
            }
            half *= 2;
        }
        [re, im]
    }
}

fn energy(s: &Spectrum) -> f32 {
    let mut sum = [0.0; 4];
    for x in s.iter().flat_map(|x| x.chunks_exact(4)) {
        for i in 0..4 {
            sum[i] += x[i] * x[i];
        }
    }
    sum.iter().sum()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A tune with some noise in it, and the same through a small room.
    fn world(i: usize) -> f32 {
        let hz = [220.0, 277.2, 329.6, 246.9][(i / 24000) % 4];
        let t = i as f64 / 48000.0 * std::f64::consts::TAU;
        let noise = ((i as u32).wrapping_mul(2654435761) >> 16) as f64 / 65536.0 - 0.5;
        ((hz * t).sin() * 0.1 + (2.0 * hz * t).sin() * 0.05 + noise * 0.004) as f32
    }
    fn room(i: usize) -> f32 {
        let at = |d: usize| if i > d { world(i - d) } else { 0.0 };
        0.3 * at(2000) - 0.1 * at(2900) + 0.05 * at(5100)
    }

    #[test]
    fn silences_the_speakers_and_keeps_the_singer() {
        let mut echo = Echo::new();
        echo.prepare();
        let (mut before, mut after, mut wrong, mut voice) = (0.0, 0.0, 0.0, 0.0);
        for b in 0..3000 {
            let sing = |i: usize| 0.05 * (i as f64 * std::f64::consts::TAU * 392.0 / 48000.0).sin() as f32;
            let singing = b >= 2000;
            let at = b * 128;
            let played: [f32; 128] = std::array::from_fn(|i| world(at + i));
            let mut mic: [f32; 128] = std::array::from_fn(|i| room(at + i) + if singing { sing(at + i) } else { 0.0 });
            let raw = mic;
            echo.quiet = !singing;
            echo.take_out(&mut mic, &played);
            for i in 0..128 {
                if (1500..2000).contains(&b) {
                    before += raw[i].powi(2);
                    after += mic[i].powi(2);
                } else if b > 2200 {
                    let want = sing(at + i - (TAPS - 1));
                    wrong += (mic[i] - want).powi(2);
                    voice += want.powi(2);
                }
            }
        }
        let db = |a: f32, b: f32| 10.0 * (a / b).log10();
        println!("echo down {:.1} dB, singer kept to {:.1} dB", db(before, after), db(voice, wrong));
        assert!(db(before, after) > 10.0 && db(voice, wrong) > 10.0);
    }

    /// A pure tone all along: in the count-in it passes for the speakers.
    #[test]
    fn a_hummed_note_is_not_the_speakers() {
        let mut echo = Echo::new();
        echo.prepare();
        let mut wrong = 0f32;
        for b in 0..3000 {
            let at = b * 128;
            let tone = |hz: f64, i: usize| (i as f64 * std::f64::consts::TAU * hz / 48000.0).sin() as f32;
            // The cue is the very note. Then comes a tune, which the microphone does not hear.
            let played: [f32; 128] =
                std::array::from_fn(|i| if b < 500 { 0.05 * tone(220.0, at + i) } else { world(at + i) });
            let mut mic: [f32; 128] = std::array::from_fn(|i| 0.12 * tone(220.0, at + i));
            (echo.quiet, echo.steady) = (b < 500, b < 500);
            echo.take_out(&mut mic, &played);
            if b == 499 {
                assert!(echo.helps(), "the filter was not fooled");
            }
            if b > 700 {
                wrong = (0..128).map(|i| (mic[i] - 0.12 * tone(220.0, at + i - (TAPS - 1))).abs()).fold(wrong, f32::max);
            }
        }
        assert!(wrong < 1e-6, "{wrong}");
    }

    #[test]
    fn leaves_the_microphone_alone_when_nothing_plays() {
        let mut echo = Echo::new();
        echo.prepare();
        for b in 0..500 {
            let mut mic: [f32; 128] = std::array::from_fn(|i| world(b * 128 + i));
            echo.quiet = true;
            echo.take_out(&mut mic, &[0.0; 128]);
            let late: [f32; 128] =
                std::array::from_fn(|i| if b * 128 + i >= TAPS - 1 { world(b * 128 + i - (TAPS - 1)) } else { 0.0 });
            assert_eq!(mic, late);
        }
    }
}
