// The whole instrument in one AudioWorklet: packed recordings, voices, room and limiter.
// The browser only decodes AAC. `render` never allocates; loading and dropping a recording does.
use std::cell::UnsafeCell;
use std::f64::consts::PI;
use std::rc::Rc;
use std::sync::Once;

const Q: usize = 128;

// ---- Recordings: 4-bit IMA ADPCM, stereo, one byte per frame, in blocks that can be entered anywhere.
const BLOCK: usize = 256;
const HEAD: usize = 6;
const INDEX: [i32; 8] = [-1, -1, -1, -1, 2, 4, 6, 8];
const STEP: [i32; 89] = [
    7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66,
    73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449,
    494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272,
    2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493,
    10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767,
];

type Moves = [(i32, u32); 89 * 16];
/// For each step size and nibble: how far to move, and the row of the next step size.
/// Worked out at the start: in the file it would be a quarter of the download.
static MOVE: Global<Moves> = Global(UnsafeCell::new([(0, 0); 89 * 16]));

/// Fills `MOVE`. Before the first `Adpcm`.
fn moves() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        for (k, to) in unsafe { &mut *MOVE.0.get() }.iter_mut().enumerate() {
            let (s, n) = (STEP[k / 16], k % 16);
            let part = |bit: usize, size: i32| if n & bit != 0 { size } else { 0 };
            let d = (s >> 3) + part(4, s) + part(2, s >> 1) + part(1, s >> 2);
            let i = ((k / 16) as i32 + INDEX[n & 7]).clamp(0, 88);
            *to = (if n & 8 != 0 { -d } else { d }, i as u32 * 16);
        }
    });
}

#[derive(Clone, Copy, Default)]
struct Adpcm {
    p: i32,
    /// Row in `MOVE`.
    i: u32,
}
impl Adpcm {
    #[inline(always)]
    fn decode(&mut self, n: u8) -> f32 {
        let (by, next) = unsafe { &*MOVE.0.get() }[(self.i + n as u32) as usize];
        self.p = (self.p + by).clamp(-32768, 32767);
        self.i = next;
        self.p as f32
    }
    fn encode(&mut self, x: f32) -> u8 {
        let s = STEP[self.i as usize / 16];
        let e = (x * 32768.).round() as i32 - self.p;
        let sign = if e < 0 { 8 } else { 0 };
        let n = sign | (e.abs() * 4 / s).min(7) as u8;
        self.decode(n);
        n
    }
    fn put(&self, out: &mut Vec<u8>) {
        out.extend((self.p as i16).to_le_bytes());
        out.push((self.i / 16) as u8);
    }
    fn get(b: &[u8]) -> Self {
        Self { p: i16::from_le_bytes([b[0], b[1]]) as i32, i: (b[2] as u32).min(88) * 16 }
    }
}

fn pack(l: &[f32], r: &[f32], state: &mut [Adpcm; 2], out: &mut Vec<u8>) {
    for (l, r) in l.chunks(BLOCK).zip(r.chunks(BLOCK)) {
        state[0].put(out);
        state[1].put(out);
        for k in 0..BLOCK {
            let at = |x: &[f32]| x.get(k).copied().unwrap_or(0.);
            out.push(state[0].encode(at(l)) | state[1].encode(at(r)) << 4);
        }
    }
}
/// Learns the opening step size, so the first milliseconds of a hammer blow are not smeared.
fn warm(l: &[f32], r: &[f32]) -> [Adpcm; 2] {
    moves();
    let mut s = [Adpcm::default(); 2];
    for (s, x) in s.iter_mut().zip([l, r]) {
        for &x in &x[..x.len().min(64)] {
            s.encode(x);
        }
        s.p = 0;
    }
    s
}

#[derive(PartialEq, Clone, Copy)]
enum Kind {
    Piano,
    Organ,
    SynthPiano,
    SynthOrgan,
    Click,
}
struct Recording {
    data: Vec<u8>,
    frames: usize,
    midi: f64,
    kind: Kind,
    /// Loop start in frames, the frame to jump from, how far back, and the fraction that overshoots.
    loops: Option<(f64, usize, usize, f64)>,
    release: f64,
}
impl Recording {
    fn new(data: Vec<u8>, midi: f64, kind: Kind, range: [f64; 2], release: f64) -> Self {
        let frames = data.len() / (BLOCK + HEAD) * BLOCK;
        let (from, to) = (range[0], range[1].round() as usize);
        let len = range[1] - range[0];
        let back = len.ceil() as usize;
        let loops = (len >= 1. && to <= frames && back <= to)
            .then(|| (from, to, back, back as f64 - len));
        Self { data, frames, midi, kind, loops, release }
    }
}

fn hz(midi: f64) -> f64 {
    440. * ((midi - 69.) / 12.).exp2()
}

/// Where to enter a pipe's recorded release so it continues the wave the loop was playing. The tail
/// is stored in phase with the loop start, and the loop is a whole number of cycles.
fn release_at(rec: &Recording, played: f64, rate: f64) -> f64 {
    let Some((from, ..)) = rec.loops else { return rec.release };
    // Below E3 the 16' rank sounds an octave lower and sets the cycle length.
    let cycle = rate / hz(if rec.midi < 52. { rec.midi - 12. } else { rec.midi });
    rec.release + (played - from).rem_euclid(cycle)
}

/// One stretch of an envelope: every frame, level = level * mul + add.
#[derive(Clone, Copy, Default)]
struct Seg {
    n: i64,
    mul: f32,
    add: f32,
}
fn line(n: i64, by: f32) -> Seg {
    Seg { n, mul: 1., add: by / n.max(1) as f32 }
}

struct Voice {
    rec: Rc<Recording>,
    bus: usize,
    start: i64,
    level: f32,
    segs: [Seg; 3],
    seg: usize,
    // Reading position: `w[1]` and `w[2]` surround it, `fr` is how far between them.
    looping: bool,
    step: f64,
    fr: f64,
    at: usize,
    dec: [Adpcm; 2],
    w: [[f32; 4]; 2],
    /// Frames passed while the part was muted, not yet skipped in the recording.
    skipped: f64,
}
impl Voice {
    fn seek(&mut self, at: usize) {
        let b = at.min(self.rec.frames - 1) / BLOCK * (BLOCK + HEAD);
        self.dec = [Adpcm::get(&self.rec.data[b..]), Adpcm::get(&self.rec.data[b + 3..])];
        self.at = at / BLOCK * BLOCK;
        while self.at < at.min(self.rec.frames) {
            self.frame();
        }
        self.at = at;
    }
    fn enter(&mut self, mut pos: f64) {
        if let (true, Some((_, to, back, over))) = (self.looping, self.rec.loops) {
            let len = back as f64 - over;
            if pos >= to as f64 {
                pos -= ((pos - to as f64) / len + 1.).floor() * len;
            }
        }
        let i = pos as usize;
        self.fr = pos - i as f64;
        self.w = [[0.; 4]; 2];
        self.seek(i.saturating_sub(1));
        for _ in 0..if i == 0 { 3 } else { 4 } {
            self.pull();
        }
    }
    #[inline(always)]
    fn frame(&mut self) -> [f32; 2] {
        let at = self.at;
        self.at += 1;
        if at >= self.rec.frames {
            return [0.; 2];
        }
        if at % BLOCK == 0 {
            let head = &self.rec.data[at / BLOCK * (BLOCK + HEAD)..];
            self.dec = [Adpcm::get(head), Adpcm::get(&head[3..])];
        }
        let n = self.rec.data[at + (at / BLOCK + 1) * HEAD];
        [self.dec[0].decode(n & 15), self.dec[1].decode(n >> 4)]
    }
    #[inline(always)]
    fn pull(&mut self) {
        if self.looping {
            if let Some((_, to, back, over)) = self.rec.loops {
                if self.at == to {
                    self.seek(to - back);
                    self.fr += over;
                }
            }
        }
        let x = self.frame();
        for (w, x) in self.w.iter_mut().zip(x) {
            *w = [w[1], w[2], w[3], x];
        }
    }
    /// Adds up to one quantum. `g` is the part's level at both ends. False when the voice is over.
    fn render(&mut self, now: i64, g: [f32; 2], out: &mut [[f32; Q]; 2]) -> bool {
        let mut k = (self.start - now).max(0) as usize;
        while k < Q {
            let Some(seg) = self.segs.get_mut(self.seg) else { return false };
            if seg.n <= 0 {
                self.seg += 1;
                continue;
            }
            let n = seg.n.min((Q - k) as i64) as usize;
            seg.n -= n as i64;
            let Seg { mul, add, .. } = *seg;
            if g == [0.; 2] {
                self.skipped += self.step * n as f64;
                self.level = self.level * mul.powi(n as i32) + add * n as f32;
                k += n;
                continue;
            }
            if self.skipped > 0. {
                let pos = self.at as f64 - 3. + self.fr + self.skipped;
                self.skipped = 0.;
                self.enter(pos);
            }
            let slope = (g[1] - g[0]) / Q as f32;
            for k in k..k + n {
                let a = self.level * (g[0] + slope * k as f32) / 32768.;
                self.level = self.level * mul + add;
                let t = self.fr as f32;
                for (out, w) in out.iter_mut().zip(&self.w) {
                    // Catmull-Rom: exact on the frame, smoother between frames than a straight line.
                    let c = 0.5 * (w[2] - w[0]);
                    let q = w[0] - 2.5 * w[1] + 2. * w[2] - 0.5 * w[3];
                    let u = 0.5 * (w[3] - w[0]) + 1.5 * (w[1] - w[2]);
                    out[k] += (((u * t + q) * t + c) * t + w[1]) * a;
                }
                self.fr += self.step;
                while self.fr >= 1. {
                    self.fr -= 1.;
                    self.pull();
                }
            }
            k += n;
        }
        (self.at as f64 + self.skipped) < (self.rec.frames + 4) as f64
            || (self.looping && self.rec.loops.is_some())
    }
}

// ---- Room: the impulse response in blocks of 128 frames, then of 1024.
struct Fft {
    rev: Vec<u16>,
    tw: Vec<[f32; 2]>,
}
impl Fft {
    fn new(n: usize) -> Self {
        let bits = n.trailing_zeros();
        let rev = (0..n as u16).map(|i| i.reverse_bits() >> (16 - bits)).collect();
        let mut tw = vec![];
        let mut half = 1;
        while half < n {
            for k in 0..half {
                let a = -PI * k as f64 / half as f64;
                tw.push([a.cos() as f32, a.sin() as f32]);
            }
            half *= 2;
        }
        Self { rev, tw }
    }
    /// In place. Swapping the two arguments gives the inverse, times n.
    fn run(&self, re: &mut [f32], im: &mut [f32]) {
        let n = self.rev.len();
        let (re, im) = (&mut re[..n], &mut im[..n]);
        for (i, &j) in self.rev.iter().enumerate() {
            let j = j as usize;
            if i < j {
                re.swap(i, j);
                im.swap(i, j);
            }
        }
        let mut half = 1;
        while half < n {
            let tw = &self.tw[half - 1..2 * half - 1];
            for (re, im) in re.chunks_exact_mut(2 * half).zip(im.chunks_exact_mut(2 * half)) {
                let (ra, rb) = re.split_at_mut(half);
                let (ia, ib) = im.split_at_mut(half);
                for ((((ra, rb), ia), ib), w) in ra.iter_mut().zip(rb).zip(ia).zip(ib).zip(tw) {
                    let (x, y) = (*rb * w[0] - *ib * w[1], *rb * w[1] + *ib * w[0]);
                    (*rb, *ib) = (*ra - x, *ia - y);
                    (*ra, *ia) = (*ra + x, *ia + y);
                }
            }
            half *= 2;
        }
    }
}

type Spectrum = [Vec<f32>; 4]; // left re, left im, right re, right im
/// Overlap-save convolution of a stereo signal; both channels share one complex transform.
struct Conv {
    n: usize,
    fft: Fft,
    past: [Vec<f32>; 2],
    work: [Vec<f32>; 2],
    ir: Vec<Spectrum>,
    seen: Vec<Spectrum>,
    sum: Spectrum,
    head: usize,
}
impl Conv {
    fn new(n: usize, ir: [&[f32]; 2]) -> Self {
        let zero = || -> Spectrum { std::array::from_fn(|_| vec![0.; n + 1]) };
        let parts = ir[0].len().div_ceil(n);
        let mut c = Self {
            n,
            fft: Fft::new(2 * n),
            past: std::array::from_fn(|_| vec![0.; 2 * n]),
            work: std::array::from_fn(|_| vec![0.; 2 * n]),
            ir: vec![],
            seen: (0..parts).map(|_| zero()).collect(),
            sum: zero(),
            head: 0,
        };
        for p in 0..parts {
            for (w, ir) in c.work.iter_mut().zip(ir) {
                w.fill(0.);
                let part = &ir[p * n..ir.len().min((p + 1) * n)];
                w[..part.len()].copy_from_slice(part);
            }
            let mut s = zero();
            c.split(&mut s);
            s.iter_mut().flatten().for_each(|x| *x /= 2. * n as f32);
            c.ir.push(s);
        }
        c
    }
    fn split(&mut self, s: &mut Spectrum) {
        let n = self.n;
        let [re, im] = &mut self.work;
        self.fft.run(re, im);
        for k in 0..=n {
            let j = (2 * n - k) & (2 * n - 1);
            s[0][k] = 0.5 * (re[k] + re[j]);
            s[1][k] = 0.5 * (im[k] - im[j]);
            s[2][k] = 0.5 * (im[k] + im[j]);
            s[3][k] = 0.5 * (re[j] - re[k]);
        }
    }
    /// Takes the next `n` frames; the reply is in `self.work[ch][n..]`.
    fn run(&mut self, x: [&[f32]; 2]) {
        let n = self.n;
        for ((past, work), x) in self.past.iter_mut().zip(&mut self.work).zip(x) {
            past.copy_within(n.., 0);
            past[n..].copy_from_slice(x);
            work.copy_from_slice(past);
        }
        let parts = self.ir.len();
        self.head = (self.head + parts - 1) % parts;
        let mut now = std::mem::take(&mut self.seen[self.head]);
        self.split(&mut now);
        self.seen[self.head] = now;
        self.sum.iter_mut().for_each(|s| s.fill(0.));
        for (p, h) in self.ir.iter().enumerate() {
            let x = &self.seen[(self.head + p) % parts];
            let (l, r) = self.sum.split_at_mut(2);
            for (s, c) in [l, r].into_iter().zip([0, 2]) {
                let (sr, si) = s.split_at_mut(1);
                let it = sr[0].iter_mut().zip(si[0].iter_mut());
                let it = it.zip(x[c].iter().zip(&x[c + 1])).zip(h[c].iter().zip(&h[c + 1]));
                for (((sr, si), (xr, xi)), (hr, hi)) in it {
                    *sr += xr * hr - xi * hi;
                    *si += xr * hi + xi * hr;
                }
            }
        }
        let [re, im] = &mut self.work;
        let s = &self.sum;
        for k in 0..=n {
            re[k] = s[0][k] - s[3][k];
            im[k] = s[1][k] + s[2][k];
        }
        for k in 1..n {
            re[2 * n - k] = s[0][k] + s[3][k];
            im[2 * n - k] = s[2][k] - s[1][k];
        }
        self.fft.run(im, re);
    }
}

const FAR: usize = 1024;
struct Room {
    b: [f64; 3],
    a: [f64; 2],
    z: [[f64; 2]; 2],
    near: Conv,
    far: Conv,
    fill: [Vec<f32>; 2],
    late: [Vec<f32>; 2],
    at: usize,
    quiet: usize,
    tail: usize,
}
impl Room {
    fn new(rate: f64) -> Self {
        let ir = impulse(rate);
        // Second-order high-pass at 180 Hz with the browser's default resonance of 1 dB.
        let w = 2. * PI * 180. / rate;
        let (c, alpha) = (w.cos(), w.sin() / (2. * 10f64.powf(0.05)));
        let a0 = 1. + alpha;
        let side = (1. + c) / 2. / a0;
        Self {
            b: [side, -2. * side, side],
            a: [-2. * c / a0, (1. - alpha) / a0],
            z: [[0.; 2]; 2],
            near: Conv::new(Q, [&ir[0][..FAR], &ir[1][..FAR]]),
            far: Conv::new(FAR, [&ir[0][FAR..], &ir[1][FAR..]]),
            fill: std::array::from_fn(|_| vec![0.; FAR]),
            late: std::array::from_fn(|_| vec![0.; FAR]),
            at: 0,
            quiet: usize::MAX,
            tail: ir[0].len() + 2 * FAR,
        }
    }
    fn run(&mut self, x: &mut [[f32; Q]; 2], out: &mut [[f32; Q]; 2]) {
        let silent = x.iter().flatten().all(|x| *x == 0.);
        self.quiet = if silent { self.quiet.saturating_add(Q) } else { 0 };
        if self.quiet > self.tail {
            return;
        }
        for (x, z) in x.iter_mut().zip(&mut self.z) {
            for x in x.iter_mut() {
                let v = *x as f64;
                let y = self.b[0] * v + z[0];
                z[0] = self.b[1] * v - self.a[0] * y + z[1];
                z[1] = self.b[2] * v - self.a[1] * y;
                *x = y as f32;
            }
            // Denormals are slow, and nobody hears -300 dB.
            z.iter_mut().filter(|z| z.abs() < 1e-15).for_each(|z| *z = 0.);
        }
        self.near.run([&x[0], &x[1]]);
        for ch in 0..2 {
            let late = &self.late[ch][self.at..self.at + Q];
            let near = &self.near.work[ch][Q..];
            for ((o, a), b) in out[ch].iter_mut().zip(near).zip(late) {
                *o += a + b;
            }
            self.fill[ch][self.at..self.at + Q].copy_from_slice(&x[ch]);
        }
        self.at += Q;
        if self.at == FAR {
            self.at = 0;
            self.far.run([&self.fill[0], &self.fill[1]]);
            for ch in 0..2 {
                self.late[ch].copy_from_slice(&self.far.work[ch][FAR..]);
            }
        }
    }
}

/// A small warm church: four early reflections, then a darkening 0.72 s tail. Always the same.
fn impulse(rate: f64) -> [Vec<f32>; 2] {
    let len = ((rate * 0.72) as usize).max(2 * FAR);
    let taps = [(0.011, 0.55, 0.38), (0.019, 0.36, 0.52), (0.029, 0.4, 0.28), (0.043, 0.24, 0.34)];
    let mut ir = [0x2f6e2b1u32, 0x5c4a19d].map(|mut seed| {
        let mut low = 0f64;
        (0..len)
            .map(|i| {
                seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                let white = seed as f64 / 4294967296. * 2. - 1.;
                let t = i as f64 / rate;
                let damp = (0.45 + t * 0.65).min(0.92);
                low = low * damp + white * (1. - damp);
                if t > 0.014 { (low * (-t * 5.6).exp() * 0.24) as f32 } else { 0. }
            })
            .collect::<Vec<f32>>()
    });
    for (t, l, r) in taps {
        let i = (t * rate) as usize;
        for (ir, g) in ir.iter_mut().zip([l, r]) {
            ir[i] += (g * 0.42) as f32;
            ir[i + 1] += (g * 0.18) as f32;
        }
    }
    // The level a browser's ConvolverNode would give it.
    let power: f64 = ir.iter().flatten().map(|x| (*x as f64).powi(2)).sum();
    let scale = 0.00125 * 44100. / rate / (power / (2 * len) as f64).sqrt();
    ir.iter_mut().flatten().for_each(|x| *x *= scale as f32);
    ir
}

// ---- Limiter: untouched below -4 dB, 12:1 above a soft knee, looking 4 ms ahead.
const AHEAD: usize = 192;
const THRESHOLD: f32 = 0.631; // -4 dB
struct Limiter {
    delay: [[f32; 256]; 2],
    at: usize,
    peak: f32,
    gain: f32,
    fall: f32,
    follow: f32,
}
impl Limiter {
    fn new(rate: f64) -> Self {
        Self {
            delay: [[0.; 256]; 2],
            at: 0,
            peak: 0.,
            gain: 1.,
            fall: (-8. / (0.12 * rate)).exp() as f32,
            follow: 1. - (-1. / (0.0008 * rate)).exp() as f32,
        }
    }
    fn target(peak: f32) -> f32 {
        if peak <= THRESHOLD {
            return 1.;
        }
        let over = 20. * (peak / THRESHOLD).log10();
        let cut = if over < 2.25 { over * over / 4.5 } else { over - 1.125 };
        10f64.powf(-cut as f64 * (11. / 12.) / 20.) as f32
    }
    fn run(&mut self, x: &mut [[f32; Q]; 2]) {
        for k in (0..Q).step_by(8) {
            let loud = x.iter().flat_map(|x| &x[k..k + 8]).fold(0f32, |m, x| m.max(x.abs()));
            self.peak = loud.max(self.peak * self.fall);
            let target = Self::target(self.peak);
            for k in k..k + 8 {
                self.gain += (target - self.gain) * self.follow;
                for (x, d) in x.iter_mut().zip(&mut self.delay) {
                    d[self.at] = x[k];
                    x[k] = d[(self.at + 256 - AHEAD) & 255] * self.gain * MAKEUP;
                }
                self.at = (self.at + 1) & 255;
            }
        }
        if self.peak < 1e-9 {
            self.peak = 0.;
        }
    }
}
/// What the browser's limiter adds to everything at these settings.
const MAKEUP: f32 = 1.2098;

// ---- Mixer
const CADENCE: usize = 5; // lines 0..=4 are the four voices and the instrument's own notes
const CUE: usize = 6; // straight to the limiter, no room
const SEND: usize = 7;
const VOICES: usize = 192;

struct Mixer {
    rate: f64,
    now: i64,
    recs: Vec<(i32, Rc<Recording>)>,
    voices: Vec<Voice>,
    gains: [[f32; 2]; 8], // current, target
    room: Room,
    limiter: Limiter,
    out: [[f32; Q]; 2],
}
impl Mixer {
    fn new(rate: f64) -> Self {
        let mut m = Self {
            rate,
            now: 0,
            recs: vec![],
            voices: Vec::with_capacity(VOICES),
            gains: [[1.; 2]; 8],
            room: Room::new(rate),
            limiter: Limiter::new(rate),
            out: [[0.; Q]; 2],
        };
        for (id, kind) in [(-1, Kind::SynthPiano), (-2, Kind::SynthOrgan)] {
            let wave = cycle(kind);
            let midi = 69. + 12. * (rate / BLOCK as f64 / 440.).log2();
            let mut data = vec![];
            let mut state = warm(&wave, &wave);
            pack(&wave, &wave, &mut state, &mut data);
            m.put(id, Recording::new(data, midi, kind, [0., BLOCK as f64], 0.));
        }
        for (id, accent) in [(-3, false), (-4, true)] {
            let wave = click(rate, accent);
            let mut data = vec![];
            pack(&wave, &wave, &mut warm(&wave, &wave), &mut data);
            m.put(id, Recording::new(data, 0., Kind::Click, [0.; 2], 0.));
        }
        m
    }
    fn get(&self, id: i32) -> Option<Rc<Recording>> {
        self.recs.iter().find(|r| r.0 == id).map(|r| r.1.clone())
    }
    fn put(&mut self, id: i32, rec: Recording) {
        self.recs.retain(|r| r.0 != id);
        self.recs.push((id, rec.into()));
    }
    fn frame(&self, sec: f64) -> i64 {
        (sec * self.rate).round() as i64
    }
    fn voice(&mut self, rec: &Rc<Recording>, bus: usize, start: i64, segs: [Seg; 3], step: f64) {
        self.voice_at(rec, bus, start, segs, step, 0., true)
    }
    fn voice_at(
        &mut self,
        rec: &Rc<Recording>,
        bus: usize,
        start: i64,
        segs: [Seg; 3],
        step: f64,
        pos: f64,
        looping: bool,
    ) {
        if self.voices.len() == VOICES {
            // ponytail: cuts the oldest; a hymn uses about 30. Fade it out if that ever changes.
            self.voices.remove(0);
        }
        let mut v = Voice {
            rec: rec.clone(),
            bus,
            start,
            level: 0.,
            segs,
            seg: 0,
            looping,
            step,
            fr: 0.,
            at: 0,
            dec: [Adpcm::default(); 2],
            w: [[0.; 4]; 2],
            skipped: 0.,
        };
        v.enter(pos);
        self.voices.push(v);
    }
    /// The note, then what the room or the strings do after the key lifts.
    fn note(&mut self, id: i32, bus: usize, midi: f64, start: f64, dur: f64, gain: f32) {
        let ok = start.abs() < 1e9 && dur > 0.005 && dur < 3600. && gain > 0.0001 && gain < 100.;
        let Some(rec) = self.get(id) else { return };
        if !ok || bus >= SEND || !(0. ..=127.).contains(&midi) {
            return;
        }
        let end = self.frame(start + dur);
        let start = self.frame(start).max(self.now);
        let len = end - start;
        if len <= 0 {
            return;
        }
        let sec = len as f64 / self.rate;
        let step = ((midi - rec.midi) / 12.).exp2();
        let frames = |s: f64| (s * self.rate).round().max(1.) as i64;
        let fade = |tau: f64| (-1. / (tau * self.rate)).exp() as f32;
        let attack = |s: f64| frames(s.min(sec * 0.45)).min(len);
        let hold = |a: i64| Seg { n: len - a, mul: 1., add: 0. };
        let tail = |gain: f32, rise: f64| {
            [line(frames(rise), gain), Seg { n: i64::MAX / 4, mul: 1., add: 0. }, Seg::default()]
        };
        let played = len as f64 * step;
        match rec.kind {
            Kind::Organ => {
                let (a, r) = (attack(0.004), frames(0.03));
                let at = release_at(&rec, played, self.rate);
                let tail = tail(gain, 0.03);
                self.voice(&rec, bus, start, [line(a, gain), hold(a), line(r, -gain)], step);
                self.voice_at(&rec, bus, end, tail, step, at, false);
            }
            Kind::Piano => {
                let a = attack(0.0015);
                // Felt dampers take longer to stop the heavy bass strings.
                let damper = 0.035 + 0.055 * ((72. - midi) / 36.).clamp(0., 1.);
                let off = Seg { n: frames(damper * 8.), mul: fade(damper), add: 0. };
                // String resonance fades with the note it came from, about 8 dB per second.
                let tail = tail(gain * 10f64.powf(-0.4 * sec) as f32, 0.02);
                self.voice(&rec, bus, start, [line(a, gain), hold(a), off], step);
                self.voice_at(&rec, bus, end, tail, step, rec.release, false);
            }
            // Heard only when the recordings are late.
            Kind::SynthPiano | Kind::SynthOrgan => {
                let piano = rec.kind == Kind::SynthPiano;
                let (a, r) = (attack(if piano { 0.006 } else { 0.016 }), if piano { 0.14 } else { 0.18 });
                let mut body = hold(a);
                if piano {
                    body.mul = 0.35f64.powf(1. / body.n.max(1) as f64) as f32;
                }
                let off = Seg { n: frames(r), mul: fade(r / 9.), add: 0. };
                let peak = gain * if piano { 0.39 } else { 0.33 };
                self.voice(&rec, bus, start, [line(a, peak), body, off], step);
            }
            Kind::Click => {}
        }
    }
    fn click(&mut self, when: f64, accent: bool) {
        let Some(rec) = self.get(if accent { -4 } else { -3 }) else { return };
        let start = self.frame(when).max(self.now);
        let level = Seg { n: 1, mul: 0., add: 1. / MAKEUP };
        let rest = Seg { n: rec.frames as i64, mul: 1., add: 0. };
        self.voice_at(&rec, CUE, start, [level, rest, Seg::default()], 1., 0., false);
    }
    /// Glides if the line is sounding, otherwise sets the level at once.
    fn gain(&mut self, i: usize, to: f32) {
        if i >= 8 || !(0. ..=8.).contains(&to) {
            return;
        }
        self.gains[i][1] = to;
        if !self.voices.iter().any(|v| v.start < self.now && (v.bus == i || i == SEND)) {
            self.gains[i][0] = to;
        }
    }
    fn stop(&mut self) {
        let (now, n) = (self.now, self.frame(0.025));
        self.voices.retain(|v| v.start < now);
        for v in &mut self.voices {
            v.segs = [line(n, -v.level), Seg::default(), Seg::default()];
            v.seg = 0;
        }
    }
    fn render(&mut self, now: i64) {
        self.now = now;
        self.out = [[0.; Q]; 2];
        let mut send = [[0.; Q]; 2];
        let mut gains = [[0.; 2]; 8];
        for (i, (g, out)) in self.gains.iter_mut().zip(&mut gains).enumerate() {
            let tau = if i == SEND { 0.03 } else { 0.015 };
            let mut next = g[1] + (g[0] - g[1]) * (-(Q as f64) / (tau * self.rate)).exp() as f32;
            if (next - g[1]).abs() < 1e-5 {
                next = g[1];
            }
            *out = [g[0], next];
            g[0] = next;
        }
        let dry = &mut self.out;
        self.voices.retain_mut(|v| {
            if v.start >= now + Q as i64 {
                return true;
            }
            v.render(now, gains[v.bus], if v.bus <= CADENCE { &mut send } else { dry })
        });
        for (dry, send) in dry.iter_mut().zip(&mut send) {
            for (k, (d, s)) in dry.iter_mut().zip(send).enumerate() {
                *d += *s;
                *s *= gains[SEND][0] + (gains[SEND][1] - gains[SEND][0]) * k as f32 / Q as f32;
            }
        }
        self.room.run(&mut send, &mut self.out);
        self.limiter.run(&mut self.out);
        self.now = now + Q as i64;
    }
}

/// One cycle of the stand-in tone: a mellow triangle for the piano, a principal chorus for the organ.
fn cycle(kind: Kind) -> Vec<f32> {
    let harmonics: [f64; 8] = if kind == Kind::SynthPiano {
        [0.81, 0.28, -0.07, 0., 0.01, 0., 0., 0.]
    } else {
        [0.64, 0.68, 0.21, 0.16, 0.12, 0.05, 0.06, 0.04]
    };
    let at = |i: usize, h: usize| (2. * PI * ((i * h) % BLOCK) as f64 / BLOCK as f64).sin();
    (0..BLOCK)
        .map(|i| harmonics.iter().enumerate().map(|(h, a)| a * at(i, h + 1)).sum::<f64>() as f32)
        .collect()
}

/// Wooden count-in tick: a falling triangle wave through a band-pass, 55 ms.
fn click(rate: f64, accent: bool) -> Vec<f32> {
    let (from, centre, peak) = if accent { (1050., 1200., 0.24) } else { (760., 880., 0.14) };
    let w = 2. * PI * centre / rate;
    let alpha = w.sin() / 5.;
    let (mut phase, mut x1, mut x2, mut y1, mut y2) = (0f64, 0., 0., 0., 0.);
    (0..(0.065 * rate) as usize)
        .map(|i| {
            let t = i as f64 / rate;
            phase += from * 0.55f64.powf((t / 0.035).min(1.)) / rate;
            let x = 1. - 4. * ((phase + 0.25).fract() - 0.5).abs();
            let y = (alpha * (x - x2) + 2. * w.cos() * y1 - (1. - alpha) * y2) / (1. + alpha);
            (x2, x1, y2, y1) = (x1, x, y1, y);
            let level = if t < 0.002 {
                peak * t / 0.002
            } else {
                peak * (0.0001f64 / peak).powf(((t - 0.002) / 0.053).min(1.))
            };
            (y * level) as f32
        })
        .collect()
}

// ---- Exports. One instance per thread: the worklet mixes, the page packs.
struct Global<T>(UnsafeCell<T>);
unsafe impl<T> Sync for Global<T> {} // wasm without threads
static MIXER: Global<Option<Mixer>> = Global(UnsafeCell::new(None));
static BYTES: Global<Vec<u8>> = Global(UnsafeCell::new(vec![]));
const CHUNK: usize = 16 * BLOCK;
static PCM: Global<[[f32; CHUNK]; 2]> = Global(UnsafeCell::new([[0.; CHUNK]; 2]));
static STATE: Global<[Adpcm; 2]> = Global(UnsafeCell::new([Adpcm { p: 0, i: 0 }; 2]));

#[allow(clippy::mut_from_ref)]
unsafe fn mixer() -> &'static mut Mixer {
    (*MIXER.0.get()).as_mut().unwrap()
}

/// Where the page writes the next 4096 left, then right, samples to pack.
#[no_mangle]
pub extern "C" fn pcm() -> *mut f32 {
    PCM.0.get().cast()
}
/// Packs `n` frames and returns the bytes: 262 for every 256 frames.
#[no_mangle]
pub unsafe extern "C" fn encode(n: usize, first: bool) -> *const u8 {
    let [l, r] = &*PCM.0.get();
    let (l, r) = (&l[..n.min(CHUNK)], &r[..n.min(CHUNK)]);
    let (state, out) = (&mut *STATE.0.get(), &mut *BYTES.0.get());
    if first {
        *state = warm(l, r);
    }
    out.clear();
    pack(l, r, state, out);
    out.as_ptr()
}

#[no_mangle]
pub unsafe extern "C" fn init(rate: f64) {
    *MIXER.0.get() = Some(Mixer::new(rate));
}
/// Room for one packed recording; `load` takes it.
#[no_mangle]
pub unsafe extern "C" fn reserve(len: usize) -> *mut u8 {
    *BYTES.0.get() = vec![0; len];
    (*BYTES.0.get()).as_mut_ptr()
}
/// Loop and release in seconds; `to` of 0 means a string, which is not looped.
#[no_mangle]
pub unsafe extern "C" fn load(id: i32, midi: f64, from: f64, to: f64, release: f64) {
    let (m, data) = (mixer(), std::mem::take(&mut *BYTES.0.get()));
    if data.len() < BLOCK + HEAD {
        return;
    }
    let kind = if to > 0. { Kind::Organ } else { Kind::Piano };
    let r = m.rate;
    m.put(id, Recording::new(data, midi, kind, [from * r, to * r], release * r));
}
/// Notes already playing keep the recording until they end.
#[no_mangle]
pub unsafe extern "C" fn unload(id: i32) {
    mixer().recs.retain(|r| r.0 != id);
}
#[no_mangle]
pub unsafe extern "C" fn note(id: i32, bus: usize, midi: f64, start: f64, dur: f64, gain: f32) {
    mixer().note(id, bus, midi, start, dur, gain)
}
#[no_mangle]
pub unsafe extern "C" fn click_at(when: f64, accent: bool) {
    mixer().click(when, accent)
}
#[no_mangle]
pub unsafe extern "C" fn gain(line: usize, to: f32) {
    mixer().gain(line, to)
}
#[no_mangle]
pub unsafe extern "C" fn stop() {
    mixer().stop()
}
#[no_mangle]
pub unsafe extern "C" fn render(frame: f64) -> *const f32 {
    let m = mixer();
    m.render(frame as i64);
    m.out.as_ptr().cast()
}

#[cfg(test)]
mod tests {
    use super::*;
    const R: f64 = 48000.;
    fn noise(seed: &mut u32) -> f64 {
        *seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        *seed as f64 / 2147483648. - 1.
    }
    fn tone(f: f64, n: usize, a: f64) -> Vec<f32> {
        (0..n).map(|i| ((i as f64 * 2. * PI * f / R).sin() * a) as f32).collect()
    }
    fn packed(x: &[f32]) -> Vec<u8> {
        let mut out = vec![];
        pack(x, x, &mut warm(x, x), &mut out);
        out
    }
    fn mix(m: &mut Mixer, sec: f64) -> Vec<f32> {
        let mut out = vec![];
        for _ in 0..(sec * R) as usize / Q {
            m.render(m.now);
            out.extend(m.out[0]);
        }
        out
    }
    /// Signal over error in dB, after the limiter's delay and fixed gain.
    fn clean(out: &[f32], want: impl Fn(usize) -> f64, range: std::ops::Range<usize>) -> f64 {
        let (mut s, mut e) = (0., 0.);
        for i in range {
            let w = want(i);
            s += w * w;
            e += (out[i + AHEAD] as f64 / MAKEUP as f64 - w).powi(2);
        }
        10. * (s / e).log10()
    }

    #[test]
    fn packing_is_clean_and_can_be_entered_anywhere() {
        let x = tone(440., 6000, 0.4);
        let mut m = Mixer::new(R);
        m.put(1, Recording::new(packed(&x), 69., Kind::Piano, [0.; 2], 5000.));
        let rec = m.get(1).unwrap();
        m.voice(&rec, CUE, 0, [line(1, 1.), Seg::default(), Seg::default()], 1.);
        let v = &mut m.voices[0];
        v.seek(0);
        let all: Vec<_> = (0..6000).map(|_| v.frame()).collect();
        for at in [0, 1, 255, 256, 257, 3333, 5999] {
            v.seek(at);
            assert_eq!(v.frame(), all[at]);
        }
        let (mut s, mut e) = (0., 0.);
        for (x, y) in x.iter().zip(&all) {
            s += x * x;
            e += (x - y[0] / 32768.).powi(2);
        }
        assert!(10. * (s / e).log10() > 38.);
    }

    #[test]
    fn a_held_pipe_and_its_release_stay_one_wave() {
        // 100 cycles of A4 do not fill a whole number of frames, and the release starts in phase.
        let len = 100. * R / 440.;
        let from = 4800.;
        let mut x = tone(440., 24000, 0.3);
        let release = 20000.;
        let phase = 2. * PI * 440. * from / R;
        for (i, x) in x[20000..].iter_mut().enumerate() {
            *x = ((i as f64 * 2. * PI * 440. / R + phase).sin() * 0.3) as f32;
        }
        let mut m = Mixer::new(R);
        let rec = Recording::new(packed(&x), 69., Kind::Organ, [from, from + len], release);
        m.put(1, rec);
        m.note(1, CUE, 69., 0., 3.0007, 1.);
        let out = mix(&mut m, 3.05);
        let want = |i: usize| (i as f64 * 2. * PI * 440. / R).sin() * 0.3;
        assert!(clean(&out, want, 1000..143_000) > 35.);
        assert!(clean(&out, want, 143_500..145_500) > 35.);
        // Stopping fades: no step larger than the tone itself makes.
        m.note(1, CUE, 69., m.now as f64 / R, 3., 1.);
        mix(&mut m, 0.5003);
        let last = m.out[0][Q - 1];
        m.stop();
        let out = mix(&mut m, 0.1);
        let mut before = last;
        for x in out {
            assert!((x - before).abs() < 0.025);
            before = x;
        }
    }

    #[test]
    fn a_shifted_string_is_in_tune() {
        let mut m = Mixer::new(R);
        m.put(1, Recording::new(packed(&tone(440., 96000, 0.3)), 69., Kind::Piano, [0.; 2], 9e4));
        for semitones in [-1., 1.] {
            m.now = 0;
            m.note(1, CUE, 69. + semitones, 0., 1.5, 1.);
            let out = mix(&mut m, 1.5);
            let want = |i: usize| (i as f64 * 2. * PI * hz(69. + semitones) / R).sin() * 0.3;
            assert!(clean(&out, want, 1000..70_000) > 35.);
            m.stop();
            mix(&mut m, 2.);
        }
    }

    #[test]
    fn room_equals_plain_convolution() {
        let ir = impulse(R);
        let mut seed = 1;
        let x: [Vec<f32>; 2] =
            std::array::from_fn(|_| (0..Q * 400).map(|_| noise(&mut seed) as f32 * 0.1).collect());
        let mut room = Room::new(R);
        (room.b, room.a) = ([1., 0., 0.], [0.; 2]);
        let mut got = [vec![], vec![]];
        for q in 0..400 {
            let mut send = [[0.; Q]; 2];
            let mut out = [[0.; Q]; 2];
            for ch in 0..2 {
                send[ch].copy_from_slice(&x[ch][q * Q..(q + 1) * Q]);
            }
            room.run(&mut send, &mut out);
            (0..2).for_each(|ch| got[ch].extend(out[ch]));
        }
        for ch in 0..2 {
            for i in [0, 700, 1023, 1024, 1025, 5000, 40000, 51000] {
                let n = ir[ch].len().min(i + 1);
                let want: f64 = (0..n).map(|k| ir[ch][k] as f64 * x[ch][i - k] as f64).sum();
                assert!((got[ch][i] as f64 - want).abs() < 2e-6, "{ch} {i}");
            }
        }
    }

    #[test]
    fn muting_a_part_does_not_move_it() {
        let run = |mute: bool| {
            let mut m = Mixer::new(R);
            let x = tone(330., 60000, 0.3);
            m.put(1, Recording::new(packed(&x), 60., Kind::Piano, [0.; 2], 6e4));
            m.gain(SEND, 0.);
            m.note(1, 0, 61.3, 0., 1., 1.);
            mix(&mut m, 0.2);
            if mute {
                m.gain(0, 0.);
            }
            mix(&mut m, 0.4);
            m.gain(0, 1.);
            mix(&mut m, 0.3);
            mix(&mut m, 0.05)
        };
        for (a, b) in run(true).iter().zip(run(false)) {
            assert!((a - b).abs() < 1e-3);
        }
    }

    #[test]
    fn stop_is_quick_and_nothing_breaks_it() {
        let mut m = Mixer::new(R);
        let (mut seed, x) = (7, tone(200., 40000, 0.9));
        for id in 0..4 {
            let range = if id % 2 == 0 { [0.; 2] } else { [2000.3, 30000.7] };
            let kind = if id % 2 == 0 { Kind::Piano } else { Kind::Organ };
            m.put(id, Recording::new(packed(&x), 60., kind, range, 31000.));
        }
        for round in 0..3000 {
            let mut r = |a: f64, b: f64| a + (noise(&mut seed) + 1.) / 2. * (b - a);
            let now = m.now as f64 / R;
            let id = r(-5., 6.) as i32;
            m.note(id, r(0., 9.) as usize, r(20., 100.), now + r(-0.1, 0.3), r(-0.1, 2.), r(0., 1.) as f32);
            match round % 50 {
                7 => m.click(now + 0.01, round % 100 == 7),
                13 => m.gain(r(0., 9.) as usize, r(0., 1.) as f32),
                29 => m.gain(r(0., 5.) as usize, 0.),
                41 => m.stop(),
                43 => m.recs.retain(|r| r.0 != id.max(0)),
                _ => {}
            }
            assert!(mix(&mut m, 0.006).iter().all(|x| x.abs() < 1.6));
        }
        for bad in [f64::NAN, f64::INFINITY, -1e300] {
            m.note(-1, 0, 60., bad, 1., 1.);
            m.note(-1, 0, 60., 0., bad, 1.);
            m.note(-1, 0, bad, 0., 1., 1.);
        }
        m.gain(SEND, 0.);
        m.stop();
        mix(&mut m, 0.03);
        assert!(m.voices.is_empty());
        mix(&mut m, 1.);
        assert!(mix(&mut m, 0.1).iter().all(|x| *x == 0.));
    }
}
