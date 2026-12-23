// Streaming YIN detector. The public PCM contract here is finite mono f32, 128 samples,
// 44100/48000 Hz. One engine per wasm instance. No allocations after construction.
mod echo;
use echo::Echo;

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
mod vec4 {
    use std::arch::wasm32::*;
    pub type V = v128;
    #[inline(always)]
    pub fn splat(x: f32) -> V {
        f32x4_splat(x)
    }
    #[inline(always)]
    pub unsafe fn load(p: *const f32) -> V {
        v128_load(p.cast())
    }
    #[inline(always)]
    pub unsafe fn save(p: *mut f32, x: V) {
        v128_store(p.cast(), x)
    }
    #[inline(always)]
    pub fn acc(s: V, x: V, y: V) -> V {
        let d = f32x4_sub(x, y);
        f32x4_add(s, f32x4_mul(d, d))
    }
    #[inline(always)]
    pub fn add(x: V, y: V) -> V {
        f32x4_add(x, y)
    }
    #[inline(always)]
    pub fn sum(a: V) -> f32 {
        f32x4_extract_lane::<0>(a)
            + f32x4_extract_lane::<1>(a)
            + f32x4_extract_lane::<2>(a)
            + f32x4_extract_lane::<3>(a)
    }
}
#[cfg(target_arch = "aarch64")]
mod vec4 {
    use std::arch::aarch64::*;
    pub type V = float32x4_t;
    #[inline(always)]
    pub fn splat(x: f32) -> V {
        unsafe { vdupq_n_f32(x) }
    }
    #[inline(always)]
    pub unsafe fn load(p: *const f32) -> V {
        vld1q_f32(p)
    }
    #[inline(always)]
    pub unsafe fn save(p: *mut f32, x: V) {
        vst1q_f32(p, x)
    }
    #[inline(always)]
    pub fn acc(s: V, x: V, y: V) -> V {
        unsafe {
            let d = vsubq_f32(x, y);
            vaddq_f32(s, vmulq_f32(d, d))
        }
    }
    #[inline(always)]
    pub fn add(x: V, y: V) -> V {
        unsafe { vaddq_f32(x, y) }
    }
    #[inline(always)]
    pub fn sum(a: V) -> f32 {
        unsafe {
            let l: [f32; 4] = std::mem::transmute(a);
            l.iter().sum()
        }
    }
}
#[cfg(not(any(
    target_arch = "aarch64",
    all(target_arch = "wasm32", target_feature = "simd128")
)))]
mod vec4 {
    pub type V = [f32; 4];
    #[inline(always)]
    pub fn splat(x: f32) -> V {
        [x; 4]
    }
    #[inline(always)]
    pub unsafe fn load(p: *const f32) -> V {
        p.cast::<V>().read_unaligned()
    }
    #[inline(always)]
    pub unsafe fn save(p: *mut f32, x: V) {
        p.cast::<V>().write_unaligned(x)
    }
    #[inline(always)]
    pub fn acc(s: V, x: V, y: V) -> V {
        std::array::from_fn(|i| {
            let d = x[i] - y[i];
            s[i] + d * d
        })
    }
    #[inline(always)]
    pub fn add(x: V, y: V) -> V {
        std::array::from_fn(|i| x[i] + y[i])
    }
    #[inline(always)]
    pub fn sum(a: V) -> f32 {
        a.iter().sum()
    }
}
use self::vec4::*;

// One 64-sample block compared at 16 neighboring lags in parallel. 4 blocks
// give the exact 256-sample difference, with no wrap, approximation or search prior.
#[inline(always)]
fn tile(x: &[f32], lag: usize, dest: &mut [f32]) {
    assert!(lag + 79 <= x.len() && dest.len() >= 16);
    let mut s = [splat(0.); 4];
    // Safety: last read at lag + 63 + 15, writes confined to dest[..16].
    unsafe {
        let p = x.as_ptr();
        for i in 0..64 {
            let b = splat(*p.add(i));
            for k in 0..4 {
                s[k] = acc(s[k], b, load(p.add(i + lag + 4 * k)));
            }
        }
        for k in 0..4 {
            save(dest.as_mut_ptr().add(4 * k), s[k]);
        }
    }
}
#[inline(always)]
fn diff(x: &[f32], lag: usize) -> f64 {
    assert!(lag + 1024 <= x.len());
    let mut s = [splat(0.); 4];
    // Safety: 64 * 16 samples, second span checked above.
    unsafe {
        let p = x.as_ptr().add(x.len() - 1024 - lag);
        for i in 0..64 {
            for k in 0..4 {
                let q = p.add(16 * i + 4 * k);
                s[k] = acc(s[k], load(q), load(q.add(lag)));
            }
        }
    }
    sum(add(add(s[0], s[1]), add(s[2], s[3]))) as f64
}
// The three adjacent fine-search lags share the same comparison window.
// Keep the reduction order of diff(), but load each reference vector once.
#[inline(always)]
fn triplet(x: &[f32], lag: usize) -> [f64; 3] {
    assert!(lag > 0 && lag + 1025 <= x.len());
    let mut sums = [[splat(0.); 4]; 3];
    // Safety: q spans the final 1024 samples. Each shifted read is inside x
    // because 0 <= lag-1 <= lag+1 <= x.len()-1024.
    unsafe {
        let p = x.as_ptr().add(x.len() - 1024);
        for i in 0..64 {
            for k in 0..4 {
                let q = p.add(16 * i + 4 * k);
                let v = load(q);
                for j in 0..3 {
                    sums[j][k] = acc(sums[j][k], v, load(q.sub(lag - 1 + j)));
                }
            }
        }
    }
    sums.map(|s| sum(add(add(s[0], s[1]), add(s[2], s[3]))) as f64)
}
#[inline]
fn vertex(a: f64, b: f64, c: f64) -> f64 {
    let d = 2. * (a - 2. * b + c);
    if d > 1e-12 {
        ((a - c) / d).clamp(-0.5, 0.5)
    } else {
        0.
    }
}
#[derive(Clone, Copy)]
struct Cache {
    sums: [f32; 224],
    valid: usize,
}
const EMPTY: Cache = Cache {
    sums: [0.; 224],
    valid: 0,
};
/// The last 160 ms of pitch. An instrument holds it within 5 cents about an eighth of
/// the time even through a room; 48 recorded singers never did.
struct Steady {
    cents: [f32; 30],
    n: usize,
}
impl Steady {
    fn hear(&mut self, hz: f64, confidence: f64) -> bool {
        if hz == 0. || confidence < 0.8 {
            self.n = 0;
            return false;
        }
        self.cents[self.n % 30] = (1200. * hz.log2()) as f32;
        self.n += 1;
        let (low, high) = self.cents.iter().fold((f32::MAX, 0f32), |(l, h), c| (l.min(*c), h.max(*c)));
        self.n >= 30 && high - low < 5.
    }
}
#[repr(C, align(16))]
pub struct Engine {
    pub input: [f32; 128],
    /// What the speakers play at the same time.
    pub played: [f32; 128],
    /// Pitch (0 for none), confidence, level, and the part of the level that may be echo.
    pub out: [f64; 4],
    echo: Echo,
    steady: Steady,
    raw: [f32; 4096],
    dec: [f32; 1024],
    energies: [[f64; 2]; 16],
    cache: [Cache; 4],
    pos: usize,
    n: usize,
    sr: usize,
    recycle: bool,
}
impl Engine {
    pub const fn new(sr: usize, recycle: bool) -> Self {
        Self {
            input: [0.; 128],
            played: [0.; 128],
            out: [0.; 4],
            echo: Echo::new(),
            steady: Steady { cents: [0.; 30], n: 0 },
            raw: [0.; 4096],
            dec: [0.; 1024],
            energies: [[0.; 2]; 16],
            cache: [EMPTY; 4],
            pos: 0,
            n: 0,
            sr,
            recycle,
        }
    }
    pub fn push(&mut self) -> bool {
        // One bad sample must not stay in the filters.
        for v in self.input.iter_mut().chain(&mut self.played) {
            if !v.is_finite() {
                *v = 0.;
            }
        }
        self.echo.take_out(&mut self.input, &self.played);
        let p = self.pos;
        let mut s = 0.;
        let mut energy = [0f64; 4];
        self.raw[p..p + 128].copy_from_slice(&self.input);
        self.raw[p + 2048..p + 2176].copy_from_slice(&self.input);
        for i in 0..32 {
            let mut a = 0.;
            for k in 0..4 {
                let v = self.input[i * 4 + k] as f64;
                a += v;
                energy[k] += v * v;
            }
            s += a;
            // No need to subtract mean in a difference. Preserve f64 for DC rejection.
            // Read backwards from the newest edge so the fixed comparison span
            // includes the latest 1024 samples, even for short periods.
            let slot = 511 - (p / 4 + i);
            self.dec[slot] = (a * 0.25) as f32;
            self.dec[slot + 512] = (a * 0.25) as f32;
        }
        let q = energy.iter().sum::<f64>();
        self.energies[p / 128] = [s, q];
        self.pos = (p + 128) & 2047;
        self.n = (self.n + 128).min(2048);
        if self.n < 2048 || self.pos & 255 != 0 {
            return false;
        }
        let head = (8 - self.pos / 256) & 3;
        // Invalidate the newly included *comparison base* block even during quiet hops.
        self.cache[head].valid = 0;
        if !self.recycle {
            for c in &mut self.cache {
                c.valid = 0
            }
        }
        let (mut tot, mut sq) = (0., 0.);
        for [a, b] in self.energies {
            tot += a;
            sq += b
        }
        let rms = (sq / 2048. - (tot / 2048.) * (tot / 2048.)).max(0.).sqrt();
        self.out = [0., 0., rms, self.echo.level().unwrap_or(-1.)];
        if rms >= 0.004 {
            self.detect(head)
        }
        self.echo.steady = self.steady.hear(self.out[0], self.out[1]);
        true
    }
    fn detect(&mut self, head: usize) {
        let sr = self.sr;
        let lo = sr / 5600;
        let hi = sr.div_ceil(220);
        let start = (2048 - self.pos) / 4;
        let x = &self.dec[start..start + 512];
        let mut v = [1f32; 224];
        let mut total = 0f64;
        let mut best = lo;
        let mut found = false;
        'scan: for base in (1..=hi).step_by(16) {
            for j in 0..4 {
                let c = &mut self.cache[(head + j) & 3];
                if c.valid < base {
                    tile(&x[j * 64..], base, &mut c.sums[base - 1..]);
                    c.valid = base + 15;
                }
            }
            for t in base..=(base + 15).min(hi) {
                let i = t - 1;
                let d = ((self.cache[0].sums[i] + self.cache[1].sums[i])
                    + (self.cache[2].sums[i] + self.cache[3].sums[i]))
                    as f64;
                total += d;
                v[t] = if total > 1e-12 {
                    (d * t as f64 / total) as f32
                } else {
                    1.
                };
                if t < lo {
                    continue;
                }
                if found {
                    if v[t] >= v[best] {
                        break 'scan;
                    }
                    best = t;
                } else if (v[t] as f64) < 0.15 {
                    found = true;
                    best = t;
                } else if v[t] < v[best] {
                    best = t;
                }
            }
        }
        if !found {
            let h = best.div_ceil(2);
            if h >= lo {
                let mut m = h;
                for t in lo.max(h - 2)..=hi.min(h + 2) {
                    if v[t] < v[m] {
                        m = t
                    }
                }
                if (v[m] as f64) < 0.42 && (v[m] as f64) <= v[best] as f64 + 0.12 {
                    best = m
                }
            }
        }
        let conf = (1. - v[best] as f64).clamp(0., 1.);
        self.out[1] = conf;
        if conf < 0.5 {
            return;
        }
        let mut coarse = best as f64;
        if best > lo && best < hi {
            coarse += vertex(v[best - 1] as f64, v[best] as f64, v[best + 1] as f64)
        }
        let min = sr / 1400 - 1;
        let max = sr.div_ceil(55);
        let mut t = ((coarse * 4. + 0.5) as usize).clamp(min, max);
        let f = &self.raw[self.pos..self.pos + 2048];
        let [mut a, mut b, mut c] = triplet(f, t);
        for _ in 0..5 {
            if a < b && a <= c && t > min {
                c = b;
                b = a;
                t -= 1;
                a = diff(f, t - 1)
            } else if c < b && t < max {
                a = b;
                b = c;
                t += 1;
                c = diff(f, t + 1)
            } else {
                break;
            }
        }
        let hz = sr as f64 / (t as f64 + vertex(a, b, c));
        if (54.99..=1400.0).contains(&hz) {
            self.out[0] = hz.max(55.)
        } else {
            self.out[1] = 0.
        }
    }
}
#[cfg(target_arch = "wasm32")]
mod abi {
    use super::*;
    // Single-threaded module with a private memory, no imports and no reentrant calls.
    // All zero until `init`, so it takes no room in the download.
    static mut E: Engine = Engine::new(0, false);
    #[no_mangle]
    pub extern "C" fn abi_version() -> u32 {
        2
    }
    #[no_mangle]
    pub extern "C" fn init(rate: usize) -> usize {
        if rate != 44100 && rate != 48000 {
            return 0;
        }
        unsafe {
            E.sr = rate;
            E.recycle = true;
            (*(&raw mut E)).echo.prepare();
            (&raw mut E.input) as usize
        }
    }
    #[no_mangle]
    pub extern "C" fn played() -> usize {
        unsafe { (&raw mut E.played) as usize }
    }
    #[no_mangle]
    pub extern "C" fn quiet(on: bool) {
        unsafe { (*(&raw mut E)).echo.quiet = on }
    }
    #[no_mangle]
    pub extern "C" fn result() -> usize {
        unsafe { (&raw mut E.out) as usize }
    }
    #[no_mangle]
    pub extern "C" fn push() -> bool {
        unsafe { (*(&raw mut E)).push() }
    }
}
#[test]
fn cache_matches_recompute() {
    for sr in [44100, 48000] {
        let (mut a, mut b) = (Engine::new(sr, true), Engine::new(sr, false));
        let mut seed = 73u32;
        for i in 0..2000 {
            for k in 0..128 {
                seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                let r = seed as f32 / u32::MAX as f32 - 0.5;
                a.input[k] = match (i / 61) % 5 {
                    0 => 0.02,
                    1 => r,
                    _ => ((i * 128 + k) as f32 * 0.029).sin() + r * 0.1,
                };
            }
            b.input = a.input;
            let ready = a.push();
            assert_eq!(ready, i >= 15 && i % 2 == 1);
            assert_eq!(ready, b.push());
            if ready {
                assert_eq!(a.out, b.out);
                assert!(a.out.iter().all(|v| v.is_finite()));
            }
        }
    }
}

#[test]
fn fused_search_matches_three_separate_lags() {
    let frame = std::array::from_fn::<_, 2048, _>(|i| (0.17 * i as f32).sin());
    for lag in 2..=874 {
        assert_eq!(
            triplet(&frame, lag),
            [
                diff(&frame, lag - 1),
                diff(&frame, lag),
                diff(&frame, lag + 1)
            ]
        );
    }
}
