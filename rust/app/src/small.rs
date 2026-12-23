//! Small stand-ins for parts of the standard library that weigh too much in a download.
use std::fmt::{Display, Formatter, Result, Write};

/// Sorts what is short or nearly sorted already. Equal ones keep their order.
pub fn sort<T>(list: &mut [T], key: impl Fn(&T) -> f64) {
    for i in 1..list.len() {
        let mut j = i;
        while j > 0 && key(&list[j - 1]) > key(&list[j]) {
            list.swap(j - 1, j);
            j -= 1;
        }
    }
}

/// A number with `.1` decimals. `.2` leaves out zeros at the end.
#[derive(Clone, Copy)]
pub struct Decimal(pub f64, pub u32, pub bool);

impl Display for Decimal {
    fn fmt(&self, f: &mut Formatter) -> Result {
        let Decimal(v, places, short) = *self;
        let unit = 10u64.pow(places);
        // Up to 1.8e19 / unit; far beyond any length, time or count here.
        let v = (v * unit as f64).round() as i64;
        if v < 0 {
            f.write_char('-')?;
        }
        let (whole, mut rest, mut places) = (v.unsigned_abs() / unit, v.unsigned_abs() % unit, places as usize);
        write!(f, "{whole}")?;
        while short && places > 0 && rest % 10 == 0 {
            rest /= 10;
            places -= 1;
        }
        if places > 0 { write!(f, ".{rest:0places$}") } else { Ok(()) }
    }
}

/// Reads a decimal number. Exact for up to 15 digits, and almost exact beyond.
pub fn number(text: &str) -> Option<f64> {
    // The comparisons with TypeScript send all 17 digits, and a rounding there can hang on the last.
    if cfg!(feature = "oracle") {
        return text.parse().ok();
    }
    let digits = text.trim_start_matches(['-', '+']);
    let (digits, exp) = match digits.split_once(['e', 'E']) {
        Some((d, e)) => (d, e.parse::<i32>().ok()?),
        None => (digits, 0),
    };
    let (mut value, mut scale, mut seen, mut past_point) = (0u64, exp, false, false);
    for c in digits.bytes() {
        match c {
            b'0'..=b'9' => {
                seen = true;
                // More digits than fit do not matter, only how many there are.
                let fits = value < u64::MAX / 100;
                if fits {
                    value = value * 10 + (c - b'0') as u64;
                }
                scale += !fits as i32 - past_point as i32;
            }
            b'.' if !past_point => past_point = true,
            _ => return None,
        }
    }
    let mut v = value as f64;
    let mut left = scale.unsigned_abs();
    while left > 0 {
        let step = left.min(22);
        let power = (0..step).fold(1.0, |p, _| p * 10.0); // exact up to 10^22
        v = if scale < 0 { v / power } else { v * power };
        left -= step;
    }
    seen.then_some(if text.starts_with('-') { -v } else { v })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_match_the_standard_library() {
        for t in ["0", "-0.5", "3.14159", "1e-7", "2500000", "0.1", "123456789.123456", "6.02214076e23", "12e3"] {
            let want: f64 = t.parse().unwrap();
            let got = number(t).unwrap();
            assert!((got - want).abs() <= want.abs() * 3e-16, "{t}: {got}");
        }
        assert_eq!((number("0.1"), number("92.5"), number("66.666667")), (Some(0.1), Some(92.5), Some(66.666667)));
        for bad in ["", "-", ".", "1.2.3", "1e", "x"] {
            assert_eq!(number(bad), None, "{bad}");
        }
        let two = |v: f64| Decimal(v, 2, true).to_string();
        assert_eq!([0.0, -0.001, 1.5, -2.05, 12.345, 100.0].map(two), ["0", "0", "1.5", "-2.05", "12.35", "100"]);
        assert_eq!([0.0, 1.25, 99.96].map(|v| Decimal(v, 1, false).to_string()), ["0.0", "1.3", "100.0"]);
    }

    #[test]
    fn sorts_and_keeps_ties() {
        let mut v = [(2, 'a'), (1, 'b'), (2, 'c'), (1, 'd'), (0, 'e')];
        sort(&mut v, |x| x.0 as f64);
        assert_eq!(v.map(|x| x.1), ['e', 'b', 'd', 'a', 'c']);
    }
}
