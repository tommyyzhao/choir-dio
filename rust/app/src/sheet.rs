//! Draws engraved music as SVG. A voice's stems, heads and so on are one shape each per line of
//! music, so a long hymn stays light for the browser.
use crate::engrave::*;
use crate::html::{Esc, N};
use crate::score::*;
use crate::small::Decimal;
use crate::theme;
use crate::timeline::Loop;
use std::fmt::Write;

const INK: &str = "var(--sheet-ink, #1B2330)";
const HARMONY: &str = "var(--sheet-harmony, #6E7B8C)";
const LINE: &str = "var(--sheet-staff, #8E99A8)";
const BAR: &str = "var(--sheet-barline, #5F6B7A)";
const GOLD: &str = "var(--sheet-gold, #8E6E33)";
const PAPER: &str = "var(--sheet-paper, #FFFFFF)";

/// Adds commands to a path, each letter with the numbers it takes.
#[inline(never)]
fn add(d: &mut String, letters: &str, numbers: &[f64]) {
    let mut left = numbers.iter();
    for c in letters.chars() {
        d.push(c);
        let count = match c {
            'V' | 'H' | 'v' | 'h' => 1,
            'M' | 'L' | 'l' => 2,
            'a' => 3,
            'Q' => 4,
            'A' => 5,
            'C' => 6,
            _ => 0,
        };
        for i in 0..count {
            let _ = write!(d, "{} ", N(*left.next().unwrap_or(&0.0)));
            // Turn, long way round, clockwise. Every arc here is half an ellipse, `a` one along a line.
            d.push_str(match (c, i) {
                ('A', 2) => "0 1 ",
                ('a', 1) => "0 1 0 ",
                ('a', 2) => "0 ",
                _ => "",
            });
        }
    }
}

macro_rules! d {
    ($d:expr, $l:literal, $($n:expr),*) => { add(&mut $d, $l, &[$($n),*]) };
}

/// A path, unless it is empty.
fn path(out: &mut String, d: &str, look: std::fmt::Arguments) {
    if !d.is_empty() {
        let _ = write!(out, "<path d=\"{d}\" {look}/>");
    }
}

fn dot(d: &mut String, x: f64, y: f64, r: f64) {
    d!(*d, "Maa", x - r, y, r, r, 2.0 * r, r, r, -2.0 * r);
}

fn clef(out: &mut String, x: f64, staff: &Staff, s: f64) {
    let ls = s * 2.0;
    if staff.clef == Clef::Bass {
        let y = staff.lines[3];
        let r = (s * 0.62).max(2.1);
        let top = staff.lines[4] - s * 0.2 - 2.0;
        let low = staff.lines[0] + s * 0.3;
        let (mut line, mut dots) = (String::new(), String::new());
        d!(line, "MCC", x + 0.5, y, x - 1.0, top, x + ls * 1.45, top, x + ls * 1.35, y + s * 0.4, x + ls * 1.25, low - 2.0, x + 2.0, low, x, low + 1.0);
        dot(&mut dots, x + r * 1.1, y, r);
        for side in [-0.75, 0.75] {
            dot(&mut dots, x + ls * 1.78, y + s * side, (s * 0.3).max(1.1));
        }
        let width = N((s * 0.44).max(1.5));
        path(out, &line, format_args!("fill=\"none\" stroke=\"{INK}\" stroke-width=\"{width}\" stroke-linecap=\"round\""));
        path(out, &dots, format_args!("fill=\"{INK}\""));
        return;
    }
    let scale = ls / 8.4;
    let y = staff.lines[1] - 29.5 * scale;
    let _ = write!(
        out,
        "<g transform=\"translate({}, {}) scale({})\" fill=\"none\" stroke=\"{INK}\">\
         <path d=\"M 9.6 29.6 C 5.8 29.6, 3.6 26.8, 4.2 23.2 C 4.9 19.2, 10.6 18.4, 13.0 21.8 C 15.2 25.0, 12.2 29.8, 8.2 29.6 C 3.4 29.2, 1.4 24.4, 2.8 19.2 C 4.6 12.6, 13.4 8.6, 12.6 2.8 C 12.1 0.2, 9.2 0.2, 8.6 3.0 L 8.2 38.0 C 8.0 41.0, 5.2 42.2, 3.4 40.6 C 2.0 39.2, 2.8 36.8, 5.0 37.0\" \
         stroke-width=\"2.1\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/>\
         <circle cx=\"5.2\" cy=\"39.4\" r=\"1.9\" fill=\"{INK}\" stroke=\"none\"/>",
        N(x), N(y), Decimal(scale, 4, true)
    );
    if staff.clef == Clef::Treble8 {
        let _ = write!(
            out,
            "<text x=\"7.5\" y=\"50.5\" text-anchor=\"middle\" font-size=\"9.5\" font-weight=\"700\" \
             font-family=\"Georgia, serif\" fill=\"{INK}\" stroke=\"none\">8</text>"
        );
    }
    out.push_str("</g>");
}

/// Sharps, flats and naturals of one colour.
#[derive(Default)]
struct Signs {
    thin: String,
    thick: String,
    flat: String,
}

impl Signs {
    fn add(&mut self, kind: Accidental, x: f64, y: f64, s: f64) {
        let mut thin = |dx: f64, from: f64, to: f64| d!(self.thin, "MV", x + s * dx, y + s * from, y + s * to);
        let mut thick = |dx: f64, from: f64, to: f64| {
            d!(self.thick, "ML", x - s * dx, y + s * from, x + s * dx, y + s * to);
        };
        match kind {
            Accidental::Sharp => {
                thin(-0.42, -1.45, 1.45);
                thin(0.42, -1.65, 1.25);
                thick(0.9, -0.35, -0.65);
                thick(0.9, 0.65, 0.35);
            }
            Accidental::Natural => {
                thin(-0.4, -1.5, 0.6);
                thin(0.4, -0.6, 1.5);
                thick(0.4, -0.55, -0.75);
                thick(0.4, 0.65, 0.45);
            }
            Accidental::Flat => {
                let left = x - s * 0.42;
                let right = x + s * 0.85;
                d!(self.flat, "MVC", left, y - s * 1.95, y + s * 0.72, right, y + s * 0.45, right, y - s * 0.72, left, y - s * 0.12);
            }
        }
    }

    fn draw(&self, out: &mut String, s: f64, color: &str) {
        for (d, width) in [
            (&self.thin, (s * 0.25).max(1.0)),
            (&self.thick, (s * 0.37).max(1.3)),
            (&self.flat, (s * 0.28).max(1.15)),
        ] {
            path(out, d, format_args!(
                "fill=\"none\" stroke=\"{color}\" stroke-width=\"{}\" stroke-linecap=\"round\" stroke-linejoin=\"round\"",
                N(width)
            ));
        }
    }
}

fn rests(out: &mut String, list: &[Rest], s: f64) {
    let (mut solid, mut quarter, mut eighth) = (String::new(), String::new(), String::new());
    for r in list {
        let (x, y) = (r.x, r.y);
        match r.rhythm {
            Rhythm::Whole | Rhythm::Half => {
                let top = if r.rhythm == Rhythm::Whole { y } else { y - s * 0.75 };
                d!(solid, "Mhvhz", x - s * 0.9, top, s * 1.8, s * 0.75, s * -1.8);
            }
            Rhythm::Quarter => d!(quarter, "MLLLC", x - s * 0.3, y - s * 1.6, x + s * 0.45, y - s * 0.6, x - s * 0.4, y + s * 0.3, x + s * 0.4, y + s * 1.2, x - s * 0.4, y + s * 1.2, x - s * 0.3, y + s * 2.0, x + s * 0.25, y + s * 2.2),
            _ => {
                dot(&mut solid, x - s * 0.35, y - s * 0.4, s * 0.38);
                d!(eighth, "MQL", x - s * 0.3, y - s * 0.3, x + s * 0.4, y - s * 0.1, x + s * 0.45, y - s * 0.7, x - s * 0.15, y + s * 1.6);
            }
        }
    }
    path(out, &solid, format_args!("fill=\"{BAR}\""));
    for (d, width) in [(&quarter, (s * 0.34).max(1.3)), (&eighth, (s * 0.28).max(1.2))] {
        path(out, d, format_args!(
            "fill=\"none\" stroke=\"{BAR}\" stroke-width=\"{}\" stroke-linecap=\"round\" stroke-linejoin=\"round\"",
            N(width)
        ));
    }
}

/// One voice on one line of music.
fn voice(out: &mut String, sys: &System, part: Part, mine: bool, s: f64, color: &str) {
    let of = |p: Part| p == part;
    if !sys.notes.iter().any(|n| of(n.part)) && !sys.ties.iter().any(|t| of(t.part)) {
        return;
    }
    out.push_str(if mine { "<g>" } else { "<g opacity=\"0.42\">" });
    let line = |out: &mut String, d: &str, width: f64, rest: &str| {
        path(out, d, format_args!("fill=\"none\" stroke=\"{color}\" stroke-width=\"{}\"{rest}", N(width)));
    };
    const ROUND: &str = " stroke-linecap=\"round\"";

    let thick = (s * 0.72).max(2.6);
    let (mut beams, mut inner, mut ties) = (String::new(), String::new(), String::new());
    for b in sys.beams.iter().filter(|b| of(b.part)) {
        d!(beams, "ML", b.x1, b.y1, b.x2, b.y2);
        if b.count == 2 {
            let below = if b.y1 > sys.y + sys.height * 0.45 { -1.0 } else { 1.0 } * (thick + 1.5);
            d!(inner, "ML", b.x1, b.y1 + below, b.x2, b.y2 + below);
        }
    }
    for t in sys.ties.iter().filter(|t| of(t.part)) {
        let bend = t.y1 + if t.above { -8.0 } else { 8.0 };
        d!(ties, "MQ", t.x1, t.y1, (t.x1 + t.x2) * 0.5, bend, t.x2, t.y2);
    }
    line(out, &beams, thick, "");
    line(out, &inner, thick * 0.8, "");
    line(out, &ties, 1.3, "");

    let (rx, ry) = (s * 1.18, s * 0.88);
    // The far right of a notehead, which leans by 18 degrees.
    let (hx, hy) = (rx * 0.951_057, rx * -0.309_017);
    let mut signs = Signs::default();
    let [mut ledger, mut hollow, mut solid, mut dots, mut stems, mut flags] = [const { String::new() }; 6];
    for n in sys.notes.iter().filter(|n| of(n.part)) {
        let (x, y) = (n.x, n.y);
        if !n.shares_head {
            for &at in &n.ledger_ys {
                d!(ledger, "Mh", x - rx * 1.55, at, rx * 3.1);
            }
            if let Some(kind) = n.accidental {
                signs.add(kind, x - rx * 2.1, y, s);
            }
            let open = matches!(n.rhythm, Rhythm::Whole | Rhythm::Half);
            let head = if open { &mut hollow } else { &mut solid };
            d!(*head, "MAAZ", x + hx, y + hy, rx, ry, -18.0, x - hx, y - hy, rx, ry, -18.0, x + hx, y + hy);
            if n.dotted {
                dot(&mut dots, x + rx * 1.65, y - s * 0.35, (s * 0.35).max(1.3));
            }
        }
        if n.rhythm != Rhythm::Whole {
            let (x, end) = (n.stem_x, n.stem_y);
            d!(stems, "MV", x, y, end);
            if !n.beamed && n.rhythm.flags() > 0 {
                let down = if n.stem_up { 1.0 } else { -1.0 };
                d!(flags, "MC", x, end, x + 6.0, end + 4.0 * down, x + 6.5, end + 11.0 * down, x + 2.5, end + 15.0 * down);
            }
        }
    }
    path(out, &ledger, format_args!("fill=\"none\" stroke=\"{LINE}\""));
    signs.draw(out, s, color);
    path(out, &hollow, format_args!("fill=\"{PAPER}\" stroke=\"{color}\" stroke-width=\"1.7\""));
    path(out, &solid, format_args!("fill=\"{color}\" stroke=\"{color}\" stroke-width=\"0.6\""));
    path(out, &dots, format_args!("fill=\"{color}\""));
    let width = if mine { 1.45 } else { 1.05 };
    line(out, &stems, width, ROUND);
    line(out, &flags, width * 1.15, ROUND);
    out.push_str("</g>");
}

fn words(out: &mut String, sys: &System) {
    let mut seen: Vec<i32> = vec![];
    for first in &sys.lyrics {
        let verse = first.verse;
        if seen.contains(&verse) {
            continue;
        }
        seen.push(verse);
        let (weight, opacity, ink) = if first.active { (700, "1", INK) } else { (400, "0.72", HARMONY) };
        let _ = write!(
            out,
            "<g class=\"sheet-verse\" data-verse=\"{verse}\" data-active-verse=\"{}\" text-anchor=\"middle\" \
             font-size=\"12\" font-weight=\"{weight}\" opacity=\"{opacity}\" fill=\"{ink}\">",
            first.active
        );
        for l in sys.lyrics.iter().filter(|l| l.verse == verse) {
            let number = if l.is_number { " text-anchor=\"end\" font-size=\"10.5\"" } else { "" };
            let _ = write!(out, "<text x=\"{}\" y=\"{}\"{number}>{}</text>", N(l.x), N(l.y), Esc(&l.text));
        }
        out.push_str("</g>");
    }
}

fn system(out: &mut String, sheet: &Sheet, sys: &System, mine: Part, dark: bool, small: bool, range: Option<Loop>) {
    let s = sheet.gap;
    let top = sys.staves.first().map_or(sys.y, |s| s.lines[4]);
    let low = sys.staves.last().map_or(sys.y + 40.0, |s| s.lines[0]);
    out.push_str("<g>");
    for l in &sys.labels {
        let _ = write!(
            out,
            "<text x=\"{}\" y=\"{}\" font-size=\"9.5\" font-weight=\"700\" fill=\"{GOLD}\" letter-spacing=\"0.03em\" style=\"text-transform:uppercase\">{}</text>",
            N(l.x), N(l.y), Esc(&l.text)
        );
    }
    if let Some(l) = range.filter(|l| l.end > sys.start && l.start < sys.end) {
        for m in &sys.measures {
            let (from, to) = (m.start.max(l.start), m.end.min(l.end));
            if to > from {
                let (x0, x1) = (m.beat_to_x(from), m.beat_to_x(to));
                let _ = write!(
                    out,
                    "<rect x=\"{}\" y=\"{}\" width=\"{}\" height=\"{}\" rx=\"4\" fill=\"rgba(142, 110, 51, 0.11)\"/>",
                    N(x0 - 3.0), N(top - 6.0), N((x1 - x0 + 6.0).max(4.0)), N(low - top + 12.0)
                );
            }
        }
    }

    let (left, right) = (sys.left_x, sys.right_x);
    if sheet.grand && sys.staves.len() == 2 {
        let mid = (top + low) * 0.5;
        let mut brace = String::new();
        d!(brace, "MCC", left - 3.0, top, left - 11.0, mid - 12.0, left - 5.0, mid - 2.0, left - 12.0, mid, left - 5.0, mid + 2.0, left - 11.0, mid + 12.0, left - 3.0, low);
        path(out, &brace, format_args!("fill=\"none\" stroke=\"{INK}\" stroke-width=\"1.6\""));
    }
    let [mut start, mut lines, mut bars, mut ends, mut dots] = [const { String::new() }; 5];
    d!(start, "MV", left, top, low);
    for y in sys.staves.iter().flat_map(|s| s.lines) {
        d!(lines, "MH", left, y, right);
    }
    path(out, &start, format_args!("stroke=\"{BAR}\" stroke-width=\"1.2\""));
    path(out, &lines, format_args!("stroke=\"{LINE}\" stroke-width=\"0.95\""));

    let mut signs = Signs::default();
    for staff in &sys.staves {
        clef(out, sys.clef_x, staff, s);
        let key = &sheet.key;
        let steps = if staff.clef == Clef::Bass { key.bass_steps } else { key.treble_steps };
        let kind = if key.fifths > 0 { Accidental::Sharp } else { Accidental::Flat };
        for (i, step) in steps.iter().enumerate() {
            let y = staff.lines[0] - (step - staff.bottom_step) as f64 * s;
            signs.add(kind, sys.key_x + i as f64 * if small { 6.5 } else { 8.5 }, y, s);
        }
        if sys.show_time {
            let x = N(sys.time_x + 4.0);
            let _ = write!(
                out,
                "<g fill=\"{INK}\" font-family=\"Georgia, serif\" font-weight=\"700\" text-anchor=\"middle\" font-size=\"{}\">\
                 <text x=\"{x}\" y=\"{}\">{}</text><text x=\"{x}\" y=\"{}\">{}</text></g>",
                if small { 12 } else { 14 },
                N(staff.lines[2] - s * 0.35), sheet.bar,
                N(staff.lines[0] - s * 0.25), sheet.beat_unit
            );
        }
    }
    signs.draw(out, s, INK);

    for m in &sys.measures {
        let goes_on = sheet.systems.iter().filter_map(|s| s.measures.last()).any(|l| l.open && l.end == m.start);
        if !small && m.number > 1 && !goes_on {
            let _ = write!(
                out,
                "<text x=\"{}\" y=\"{}\" text-anchor=\"middle\" font-size=\"8.5\" font-weight=\"600\" fill=\"{HARMONY}\">{}</text>",
                N(m.x0), N(top - 3.0), m.number
            );
        }
        let x = m.x1;
        if m.repeat_end {
            for y in sys.staves.iter().flat_map(|staff| [staff.lines[2] - s, staff.lines[2] + s]) {
                dot(&mut dots, x - 8.5, y, 1.55);
            }
        }
        if m.is_final || m.repeat_end {
            d!(bars, "MV", x - 4.0, top, low);
            d!(ends, "MV", x, top, low);
        } else if !m.open {
            d!(bars, "MV", x, top, low);
        }
    }
    path(out, &dots, format_args!("fill=\"{INK}\""));
    path(out, &bars, format_args!("stroke=\"{BAR}\""));
    path(out, &ends, format_args!("stroke=\"{INK}\" stroke-width=\"2.6\""));

    rests(out, &sys.rests, s);
    // The singer's own notes lie on top.
    for part in PARTS.into_iter().filter(|p| *p != mine).chain([mine]) {
        voice(out, sys, part, part == mine || !sheet.grand, s, theme::tint(part, dark).main);
    }
    words(out, sys);
    out.push_str("</g>");
}

/// The contents of an SVG of `sheet.width` by `sheet.height`.
pub fn draw(sheet: &Sheet, mine: Part, dark: bool, small: bool, range: Option<Loop>) -> String {
    let mut out = String::new();
    for sys in &sheet.systems {
        system(&mut out, sheet, sys, mine, dark, small, range);
    }
    out
}

/// The playhead and the glow of the singer's note, on their own layer above the score.
pub fn overlay(sheet: &Sheet, mine: Part, dark: bool, beat: f64) -> String {
    let mut out = String::new();
    let Some(head) = sheet.beat_to_position(beat) else { return out };
    let tint = theme::tint(mine, dark);
    let (rx, ry) = (sheet.gap * 1.18, sheet.gap * 0.88);
    let sounds = |n: &&SheetNote| n.mine && beat >= n.start - 0.02 && beat < n.end + 0.02;
    for n in sheet.systems[head.system].notes.iter().filter(sounds) {
        for (grow, opacity) in [(6.5, "0.65"), (3.8, "1")] {
            let _ = write!(
                out,
                "<ellipse cx=\"{}\" cy=\"{}\" rx=\"{}\" ry=\"{}\" fill=\"{}\" opacity=\"{opacity}\"/>",
                N(n.x), N(n.y), N(rx + grow), N(ry + grow), tint.soft
            );
        }
    }
    let _ = write!(
        out,
        "<rect data-testid=\"sheet-playhead\" x=\"{}\" y=\"{}\" width=\"3\" height=\"{}\" rx=\"1.5\" fill=\"{}\" opacity=\"0.76\"/>",
        N(head.x - 1.5), N(head.top), N((head.bottom - head.top).max(20.0)), tint.main
    );
    out
}
