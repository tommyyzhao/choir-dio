//! Colours of the voices and of the pitch view, as CSS colours.
use crate::score::{round, Part};

/// The shades of one voice. Its `main` colour also draws it when it is not the singer's own part.
#[derive(Debug)]
pub struct Tint {
    pub main: &'static str,
    pub soft: &'static str,
    pub border: &'static str,
    pub glow: &'static str,
    pub ribbon: &'static str,
    pub ribbon_active: &'static str,
    pub label: &'static str,
    /// Degrees on the colour wheel.
    pub hue: f64,
    /// `main` as shares of 1, for WebGL.
    pub rgb: [f32; 3],
}

macro_rules! tint {
    ($main:literal $r:literal $g:literal $b:literal, $label:literal $hue:literal,
     $soft:literal $border:literal $glow:literal $ribbon:literal $active:literal) => {
        Tint {
            main: $main,
            soft: tint!(@ $r $g $b $soft),
            border: tint!(@ $r $g $b $border),
            glow: tint!(@ $r $g $b $glow),
            ribbon: tint!(@ $r $g $b $ribbon),
            ribbon_active: tint!(@ $r $g $b $active),
            label: $label,
            hue: $hue,
            rgb: [$r as f32 / 255.0, $g as f32 / 255.0, $b as f32 / 255.0],
        }
    };
    (@ $r:literal $g:literal $b:literal $a:literal) => {
        concat!("rgba(", $r, ", ", $g, ", ", $b, ", ", $a, ")")
    };
}

static LIGHT_TINTS: [Tint; 4] = [
    tint!("#BE4668" 190 70 104, "Rose Coral" 343.0, 0.12 0.42 0.3 0.4 0.8),
    tint!("#883D7E" 136 61 126, "Mulberry" 308.0, 0.12 0.42 0.3 0.4 0.8),
    tint!("#0F767B" 15 118 123, "Deep Teal" 183.0, 0.12 0.42 0.3 0.4 0.8),
    tint!("#494696" 73 70 150, "Royal Indigo" 242.0, 0.12 0.42 0.3 0.4 0.8),
];
static DARK_TINTS: [Tint; 4] = [
    tint!("#F06E93" 240 110 147, "Rose Coral" 343.0, 0.2 0.56 0.44 0.46 0.85),
    tint!("#CC78C2" 204 120 194, "Mulberry" 308.0, 0.2 0.56 0.44 0.46 0.85),
    tint!("#3AD0D6" 58 208 214, "Deep Teal" 183.0, 0.2 0.56 0.44 0.46 0.85),
    tint!("#8F8CF0" 143 140 240, "Royal Indigo" 242.0, 0.2 0.56 0.44 0.46 0.85),
];

pub fn tint(part: Part, dark: bool) -> &'static Tint {
    let tints = if dark { &DARK_TINTS } else { &LIGHT_TINTS };
    &tints[part as usize]
}

/// What the pitch view is drawn with.
#[derive(Debug)]
pub struct Theme {
    pub dark: bool,
    pub background: &'static str,
    pub linen: &'static str,
    pub border: &'static str,
    pub ink: &'static str,
    pub ink_muted: &'static str,
    pub brass: &'static str,
    pub slate: &'static str,
    pub sage: &'static str,
    pub amber: &'static str,
    pub terracotta: &'static str,
    pub neutral_dot: &'static str,
    pub grid_scale: &'static str,
    pub grid_fifth: &'static str,
    pub grid_tonic: &'static str,
    pub measure_line: &'static str,
    pub beat_tick: &'static str,
    pub loop_wash: &'static str,
    pub loop_border: &'static str,
    pub now_line: &'static str,
    pub lyric_highlight: &'static str,
    pub halo_fill: &'static str,
    pub halo_border: &'static str,
    /// Between sage and amber: at the edge of what counts as in tune.
    pub near: &'static str,
    /// Notes of a phrase sung well, and the mark above it.
    pub gold: &'static str,
    pub gold_mark: &'static str,
}

static LIGHT: Theme = Theme {
    dark: false,
    background: "#FBF8F3",
    linen: "#F2ECE3",
    border: "#E1D7CC",
    ink: "#1E2233",
    ink_muted: "#5B6075",
    brass: "#8E6E33",
    slate: "#494696",
    sage: "#1E7A55",
    amber: "#C2801E",
    terracotta: "#B84448",
    neutral_dot: "#828B97",
    grid_scale: "rgba(30, 34, 51, 0.08)",
    grid_fifth: "rgba(182, 134, 54, 0.22)",
    grid_tonic: "rgba(15, 118, 123, 0.28)",
    measure_line: "rgba(30, 34, 51, 0.14)",
    beat_tick: "rgba(30, 34, 51, 0.055)",
    loop_wash: "rgba(182, 134, 54, 0.11)",
    loop_border: "rgba(182, 134, 54, 0.45)",
    now_line: "rgba(190, 70, 104, 0.78)",
    lyric_highlight: "rgba(190, 70, 104, 0.15)",
    halo_fill: "rgba(255, 253, 249, 0.94)",
    halo_border: "rgba(216, 202, 190, 0.85)",
    near: "#3E7D4A",
    gold: "#D99B26",
    gold_mark: "#B87E14",
};

static DARK: Theme = Theme {
    dark: true,
    background: "#101524",
    linen: "#171D31",
    border: "rgba(186, 208, 245, 0.16)",
    ink: "#F4F2FA",
    ink_muted: "#A6ACCB",
    brass: "#E0B96B",
    slate: "#8F8CF0",
    sage: "#4CD49A",
    amber: "#F0AE4A",
    terracotta: "#F06E76",
    neutral_dot: "#9097B5",
    grid_scale: "rgba(232, 236, 255, 0.075)",
    grid_fifth: "rgba(224, 185, 107, 0.24)",
    grid_tonic: "rgba(143, 140, 240, 0.34)",
    measure_line: "rgba(232, 236, 255, 0.16)",
    beat_tick: "rgba(232, 236, 255, 0.05)",
    loop_wash: "rgba(224, 185, 107, 0.12)",
    loop_border: "rgba(224, 185, 107, 0.52)",
    now_line: "rgba(240, 110, 147, 0.82)",
    lyric_highlight: "rgba(240, 110, 147, 0.22)",
    halo_fill: "rgba(22, 24, 36, 0.88)",
    halo_border: "rgba(143, 140, 240, 0.32)",
    near: "#78DE90",
    gold: "#F5C96B",
    gold_mark: "#FFD97D",
};

pub fn theme(dark: bool) -> &'static Theme {
    if dark {
        &DARK
    } else {
        &LIGHT
    }
}

impl Theme {
    /// From green through amber to red the further a voice is from its note; grey when unknown.
    pub fn pitch(&self, cents: Option<f64>) -> String {
        let Some(off) = cents.map(|c| round(c.abs()).min(120.0)) else { return self.neutral_dot.into() };
        if off <= 40.0 {
            mix(self.sage, self.near, (off - 22.0) / 18.0)
        } else if off <= 75.0 {
            mix(self.near, self.amber, (off - 40.0) / 35.0)
        } else {
            mix(self.amber, self.terracotta, (off - 75.0) / 45.0)
        }
    }
}

/// A colour between two written as `#RRGGBB`.
fn mix(a: &str, b: &str, share: f64) -> String {
    let share = share.clamp(0.0, 1.0);
    let part = |s: &str, i: usize| u8::from_str_radix(&s[i..i + 2], 16).unwrap_or(0) as f64;
    let [r, g, b] = [1, 3, 5].map(|i| {
        let (from, to) = (part(a, i), part(b, i));
        round(from + (to - from) * share) as u8
    });
    format!("#{r:02X}{g:02X}{b:02X}")
}
