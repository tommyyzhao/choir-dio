//! Drawings: icons of the controls, the four voices, medals and the choir's rose window.
use crate::score::{Part, PARTS};
use crate::html::N;
use crate::small::Decimal;
use crate::theme;

/// The drawing, its box, and whether it is filled rather than drawn with lines.
type Drawing = (&'static str, u32, bool);

pub const SUN: Drawing = (r##"<circle cx="10" cy="10" r="3.6" fill="currentColor"/><path d="M10 2.6V4.3M10 15.7V17.4M2.6 10H4.3M15.7 10H17.4M4.8 4.8L6 6M14 14L15.2 15.2M15.2 4.8L14 6M6 14L4.8 15.2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>"##, 20, false);
pub const MOON: Drawing = (r##"<path d="M13.6 3.5C9.5 3.9 6.3 7.3 6.3 11.4C6.3 15.6 9.9 18 14.2 16.9C11.4 15.8 10.1 12.8 10.7 9.8C11.2 7.1 12.7 5 13.6 3.5Z"/><path d="M15.3 5.5L15.9 7L17.4 7.6L15.9 8.2L15.3 9.7L14.7 8.2L13.2 7.6L14.7 7Z" opacity="0.85"/>"##, 20, true);
pub const BACK: Drawing = (r##"<path d="M12.5 4.5L7 10L12.5 15.5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>"##, 20, false);
pub const CHEVRON_DOWN: Drawing = (r##"<path d="M5.5 7.75L10 12.25L14.5 7.75" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>"##, 20, false);
pub const SEARCH: Drawing = (r##"<circle cx="9" cy="9" r="5.2" stroke="currentColor" stroke-width="1.8"/><path d="M13.1 13.1L16.6 16.6" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/>"##, 20, false);
pub const SETTINGS: Drawing = (r##"<path d="M4 6H16M4 14H16" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><circle cx="7.5" cy="6" r="2.2" fill="currentColor"/><circle cx="12.5" cy="14" r="2.2" fill="currentColor"/>"##, 20, false);
pub const PLAY: Drawing = (r##"<path d="M6.4 4.3C5.7 3.9 5 4.4 5 5.2V14.8C5 15.6 5.7 16.1 6.4 15.7L15.2 10.9C15.9 10.5 15.9 9.5 15.2 9.1Z"/>"##, 20, true);
pub const PAUSE: Drawing = (r##"<rect x="5.5" y="4.2" width="3.4" height="11.6" rx="1.5"/><rect x="11.1" y="4.2" width="3.4" height="11.6" rx="1.5"/>"##, 20, true);
pub const RESTART: Drawing = (r##"<rect x="4.5" y="4.8" width="2.2" height="10.4" rx="1.1"/><path d="M14.4 5C15 4.7 15.6 5.1 15.6 5.8V14.2C15.6 14.9 15 15.3 14.4 15L7.8 10.8C7.2 10.4 7.2 9.6 7.8 9.2Z"/>"##, 20, true);
pub const TUNING_FORK: Drawing = (r##"<path d="M7.2 3.2V8.8C7.2 10.5 8.4 11.7 10 11.7C11.6 11.7 12.8 10.5 12.8 8.8V3.2M10 11.7V16.8" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"/><circle cx="10" cy="17.1" r="1.2" fill="currentColor"/><path d="M4.2 5.4C3.5 6.3 3.5 7.7 4.2 8.6M15.8 5.4C16.5 6.3 16.5 7.7 15.8 8.6" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" opacity="0.7"/>"##, 20, false);
pub const LOOP: Drawing = (r##"<path d="M5.5 8.5C5.5 6.3 7.3 4.8 9.5 4.8H14.5M14.5 4.8L12.3 2.8M14.5 4.8L12.3 6.8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M14.5 11.5C14.5 13.7 12.7 15.2 10.5 15.2H5.5M5.5 15.2L7.7 13.2M5.5 15.2L7.7 17.2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>"##, 20, false);
pub const MIC: Drawing = (r##"<rect x="7.4" y="3.2" width="5.2" height="8.4" rx="2.6" stroke="currentColor" stroke-width="1.75"/><path d="M5 9.8C5 12.6 7.2 14.6 10 14.6C12.8 14.6 15 12.6 15 9.8M10 14.6V17.2M7.6 17.2H12.4" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"/>"##, 20, false);
pub const GITHUB: Drawing = (r##"<path d="M12 1.5C6.2 1.5 1.5 6.2 1.5 12c0 4.64 3.01 8.58 7.18 9.97.53.1.72-.23.72-.51 0-.25-.01-1.08-.01-1.96-2.92.63-3.54-1.24-3.54-1.24-.48-1.21-1.17-1.53-1.17-1.53-.95-.65.07-.64.07-.64 1.05.07 1.61 1.08 1.61 1.08.94 1.6 2.46 1.14 3.06.87.09-.68.37-1.14.67-1.4-2.33-.26-4.78-1.17-4.78-5.19 0-1.15.41-2.08 1.08-2.82-.11-.27-.47-1.33.1-2.78 0 0 .88-.28 2.89 1.08a10.1 10.1 0 0 1 2.63-.35c.89 0 1.79.12 2.63.35 2.01-1.36 2.89-1.08 2.89-1.08.57 1.45.21 2.51.1 2.78.67.74 1.08 1.67 1.08 2.82 0 4.03-2.46 4.92-4.8 5.18.38.33.72.97.72 1.95 0 1.41-.01 2.54-.01 2.89 0 .28.19.61.73.51A10.5 10.5 0 0 0 22.5 12C22.5 6.2 17.8 1.5 12 1.5Z"/>"##, 24, true);

const CRITTERS: [&str; 4] = [
    // A lark.
    r##"<path d="M2.2 18.2L9.2 19.6L3.4 23.4L8.6 22.4Z" fill="currentColor" opacity="0.88"/><path d="M12.2 9.4C12.8 4.6 16.4 2.4 19.6 4.4C17.6 5.6 17.5 7.4 18.6 8.6Z" fill="currentColor"/><path d="M7.6 20.6C6.4 15.8 9.2 10.6 14.4 9.2C18.6 8.1 22.8 10.6 23.6 14.8C24.5 19.6 21.8 25.4 16.4 26.8C11.8 28 8.6 24.8 7.6 20.6Z" fill="currentColor"/><path d="M22.8 12.2L29.2 10.2L23.5 14.2Z" fill="currentColor"/><path d="M23.3 14.4L28.2 15.6L22.6 16.4Z" fill="currentColor" opacity="0.85"/><path d="M10.8 19.2C11.8 15.6 16.4 15.2 18.8 18.2C17.4 22.4 12.4 22.8 10.8 19.2Z" fill="var(--critter-shine, #FFFFFF)" opacity="0.46"/><circle cx="19.2" cy="13.2" r="1.75" fill="var(--critter-eye, #1E2233)"/><circle cx="19.8" cy="12.6" r="0.62" fill="var(--critter-shine, #FFFFFF)"/><ellipse cx="17.8" cy="15.8" rx="1.7" ry="1.05" fill="#FDA4AF" opacity="0.78"/><path d="M27.4 7.6V3.6L30.2 2.9" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" fill="none"/><circle cx="26.3" cy="8.1" r="1.35" fill="currentColor"/>"##,
    // a dove.
    r##"<path d="M13.6 14.4C10.2 9.4 6.2 6.4 4.2 7.8C3.2 8.6 4.4 11.4 6.6 13.4C4.8 13.8 5.2 15.8 7.8 16.8Z" fill="currentColor" opacity="0.86"/><path d="M2.6 22.2L9.8 19.2L9.2 24.4L3.8 25.4Z" fill="currentColor" opacity="0.82"/><path d="M8.6 21.8C8.4 17.6 11.4 13.4 15.4 11.2C17.2 8.2 20.6 7.4 23.2 9.4C25.2 11 25.4 14.2 23.8 16.8C23.8 21.8 19.8 26.6 14 26.8C10.8 26.9 8.7 24.6 8.6 21.8Z" fill="currentColor"/><path d="M11.6 19.6C13 15.8 17.8 15.4 19.6 19C17.8 22.8 13 23 11.6 19.6Z" fill="var(--critter-shine, #FFFFFF)" opacity="0.48"/><path d="M24.2 11.6L27.8 12.6L24.1 13.9Z" fill="currentColor"/><path d="M26.8 13.1C28.4 14.4 29.4 16.2 29.8 17.8" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" fill="none" opacity="0.85"/><ellipse cx="28.6" cy="15.2" rx="1.8" ry="1" transform="rotate(-28 28.6 15.2)" fill="currentColor" opacity="0.82"/><path d="M19.8 11.6C20.5 10.6 22 10.6 22.7 11.6" stroke="var(--critter-eye, #1E2233)" stroke-width="1.65" stroke-linecap="round" fill="none"/><ellipse cx="21.4" cy="14" rx="1.6" ry="1" fill="#FDA4AF" opacity="0.74"/>"##,
    // a fox.
    r##"<path d="M5.6 14.2L4.2 3.2L13.2 8.8Z" fill="currentColor" stroke-linejoin="round"/><path d="M26.4 14.2L27.8 3.2L18.8 8.8Z" fill="currentColor" stroke-linejoin="round"/><path d="M7.1 12.2L6.2 6.2L11.2 9.4Z" fill="var(--critter-shine, #FFFFFF)" opacity="0.52"/><path d="M24.9 12.2L25.8 6.2L20.8 9.4Z" fill="var(--critter-shine, #FFFFFF)" opacity="0.52"/><path d="M16 8.2C20.4 8.2 24.4 10.4 26.2 14L29 17.6L25.6 20.4C23.8 24.2 19.6 27.6 16 28.2C12.4 27.6 8.2 24.2 6.4 20.4L3 17.6L5.8 14C7.6 10.4 11.6 8.2 16 8.2Z" fill="currentColor"/><path d="M4.6 17.8C7.6 16.4 11.4 17.6 16 21.2C20.6 17.6 24.4 16.4 27.4 17.8L25.2 20.6C23.4 24.1 19.5 27.3 16 27.9C12.5 27.3 8.6 24.1 6.8 20.6Z" fill="var(--critter-shine, #FFFFFF)" opacity="0.62"/><circle cx="11.6" cy="15.8" r="1.65" fill="var(--critter-eye, #1E2233)"/><circle cx="20.4" cy="15.8" r="1.65" fill="var(--critter-eye, #1E2233)"/><circle cx="12.1" cy="15.2" r="0.55" fill="var(--critter-shine, #FFFFFF)"/><circle cx="20.9" cy="15.2" r="0.55" fill="var(--critter-shine, #FFFFFF)"/><ellipse cx="16" cy="23.2" rx="2.35" ry="1.7" fill="var(--critter-eye, #1E2233)"/><ellipse cx="9.2" cy="18.6" rx="1.6" ry="0.95" fill="#FDA4AF" opacity="0.68"/><ellipse cx="22.8" cy="18.6" rx="1.6" ry="0.95" fill="#FDA4AF" opacity="0.68"/>"##,
    // a bear.
    r##"<circle cx="7.4" cy="8.2" r="4.5" fill="currentColor"/><circle cx="24.6" cy="8.2" r="4.5" fill="currentColor"/><circle cx="7.4" cy="8.2" r="2.2" fill="var(--critter-shine, #FFFFFF)" opacity="0.48"/><circle cx="24.6" cy="8.2" r="2.2" fill="var(--critter-shine, #FFFFFF)" opacity="0.48"/><ellipse cx="16" cy="16.4" rx="11.4" ry="10.2" fill="currentColor"/><ellipse cx="16" cy="19.6" rx="5.6" ry="4.3" fill="var(--critter-shine, #FFFFFF)" opacity="0.6"/><circle cx="11.2" cy="14" r="1.65" fill="var(--critter-eye, #1E2233)"/><circle cx="20.8" cy="14" r="1.65" fill="var(--critter-eye, #1E2233)"/><circle cx="11.7" cy="13.4" r="0.55" fill="var(--critter-shine, #FFFFFF)"/><circle cx="21.3" cy="13.4" r="0.55" fill="var(--critter-shine, #FFFFFF)"/><ellipse cx="16" cy="18.2" rx="2.55" ry="1.7" fill="var(--critter-eye, #1E2233)"/><path d="M16 19.7V21.1M13.6 21.1C14.5 22.3 17.5 22.3 18.4 21.1" stroke="var(--critter-eye, #1E2233)" stroke-width="1.35" stroke-linecap="round" fill="none"/><path d="M11.6 26.8L16 25.3L20.4 26.8L19.8 29.4L16 27.9L12.2 29.4Z" fill="currentColor" opacity="0.92"/><circle cx="16" cy="27.2" r="1.15" fill="var(--critter-shine, #FFFFFF)" opacity="0.72"/>"##,
];

pub fn icon((body, view, filled): Drawing, size: u32, class: &str) -> String {
    let fill = if filled { "currentColor" } else { "none" };
    let class = if class.is_empty() { String::new() } else { format!(" class=\"{class}\"") };
    format!(
        "<svg width=\"{size}\" height=\"{size}\" viewBox=\"0 0 {view} {view}\" fill=\"{fill}\" \
         aria-hidden=\"true\"{class}>{body}</svg>"
    )
}

#[derive(Clone, Copy, PartialEq)]
pub enum Mood {
    Idle,
    Active,
    Radiant,
}

pub fn critter(part: Part, size: u32, mood: Mood) -> String {
    let (class, halo) = match mood {
        Mood::Idle => ("", String::new()),
        Mood::Active => (" voice-icon-active", String::new()),
        Mood::Radiant => (" voice-icon-radiant", {
            let spark = if matches!(part, Part::Soprano | Part::Alto) {
                "M4.8 2.4L5.5 4.2L7.3 4.9L5.5 5.6L4.8 7.4L4.1 5.6L2.3 4.9L4.1 4.2Z"
            } else {
                "M16 1L16.7 2.8L18.5 3.5L16.7 4.2L16 6L15.3 4.2L13.5 3.5L15.3 2.8Z"
            };
            format!(
                "<g class=\"voice-icon-radiant-aura\" fill=\"#F2C14E\"><circle cx=\"16\" cy=\"16\" r=\"14.4\" opacity=\"0.2\"/>\
                 <path d=\"{spark}\" opacity=\"0.95\"/>\
                 <path d=\"M27.6 24.4L28.1 25.8L29.5 26.3L28.1 26.8L27.6 28.2L27.1 26.8L25.7 26.3L27.1 25.8Z\" opacity=\"0.9\"/></g>"
            )
        }),
    };
    format!(
        "<svg width=\"{size}\" height=\"{size}\" viewBox=\"0 0 32 32\" aria-hidden=\"true\" \
         class=\"voice-icon{class}\">{halo}{}</svg>",
        CRITTERS[part as usize]
    )
}

struct Metal {
    name: &'static str,
    main: &'static str,
    rim: &'static str,
    back: &'static str,
    shine: &'static str,
    jewel: &'static str,
}

const fn metal(
    name: &'static str, main: &'static str, rim: &'static str, back: &'static str, shine: &'static str,
    jewel: &'static str,
) -> Metal {
    Metal { name, main, rim, back, shine, jewel }
}

static METALS: [Metal; 5] = [
    metal("", "#828B97", "rgba(130, 139, 151, 0.4)", "rgba(130, 139, 151, 0.1)", "rgba(255, 255, 255, 0.2)", "#828B97"),
    metal("Played", "#C2801E", "#A66918", "rgba(194, 128, 30, 0.16)", "#F6D59B", "#D99B43"),
    metal("Silver", "#7E8BA3", "#98A7C2", "rgba(126, 139, 163, 0.18)", "#E6EEF9", "#B6C5DC"),
    metal("Gold", "#D4A024", "#B88416", "rgba(212, 160, 36, 0.2)", "#FFF1B8", "#F2C955"),
    metal("Mastered", "#E5B230", "#BE4668", "rgba(229, 178, 48, 0.22)", "#FFF5C8", "#F06E93"),
];

fn emblem(tier: usize) -> String {
    let m = &METALS[tier];
    let star = |x: &str, y: &str, scale: &str, fill: &str, line: &str, width: &str| {
        format!(
            "<path d=\"M0 -5.6 L1.55 -1.85 L5.55 -1.5 L2.5 1.15 L3.42 5.1 L0 3 L-3.42 5.1 L-2.5 1.15 L-5.55 -1.5 L-1.55 -1.85 Z\" \
             transform=\"translate({x} {y}) scale({scale})\" fill=\"{fill}\" stroke=\"{line}\" stroke-width=\"{width}\" stroke-linejoin=\"round\"/>"
        )
    };
    match tier {
        0 => star("12", "12", "0.9", "none", m.main, "1.3\" stroke-dasharray=\"2 1.6\" opacity=\"0.65"),
        1 => star("12", "12.2", "1.05", m.main, m.shine, "0.65"),
        2 => ["8.5", "15.5"].map(|x| star(x, "12.3", "0.74", m.shine, m.main, "0.9")).concat(),
        3 => [("12", "8.7", "0.72"), ("7.9", "14.5", "0.62"), ("16.1", "14.5", "0.62")]
            .map(|(x, y, scale)| star(x, y, scale, m.jewel, m.rim, "0.75"))
            .concat(),
        _ => format!(
            "<path d=\"M5.6 15.8 L4.8 9.2 L8.8 11.8 L12 6.8 L15.2 11.8 L19.2 9.2 L18.4 15.8 Z\" fill=\"{}\" \
             stroke=\"{shine}\" stroke-width=\"0.7\" stroke-linejoin=\"round\"/>\
             <rect x=\"6.2\" y=\"16.2\" width=\"11.6\" height=\"1.8\" rx=\"0.9\" fill=\"{}\"/>\
             <circle cx=\"12\" cy=\"12.9\" r=\"1.25\" fill=\"{}\"/>\
             <circle cx=\"8.4\" cy=\"13.8\" r=\"0.8\" fill=\"{shine}\"/><circle cx=\"15.6\" cy=\"13.8\" r=\"0.8\" fill=\"{shine}\"/>",
            m.main, m.rim, m.jewel, shine = m.shine
        ),
    }
}

/// The small medal of a song card.
pub fn medal(tier: i32) -> String {
    let tier = tier.clamp(0, 4) as usize;
    let m = &METALS[tier];
    let ring = if tier >= 3 {
        format!("<circle cx=\"12\" cy=\"12\" r=\"8.4\" stroke=\"{}\" stroke-width=\"0.65\" opacity=\"0.65\"/>", m.shine)
    } else {
        String::new()
    };
    format!(
        "<span class=\"medal-badge medal-badge-card medal-tier-{tier}\" title=\"{name}\" data-testid=\"medal-badge\" data-tier=\"{tier}\">\
         <svg width=\"20\" height=\"20\" viewBox=\"0 0 24 24\" fill=\"none\" role=\"img\" aria-label=\"{name}\" class=\"medal-badge-svg\">\
         <circle cx=\"12\" cy=\"12\" r=\"10.2\" fill=\"{}\" stroke=\"{}\" stroke-width=\"{}\"/>{ring}{}</svg></span>",
        m.back, m.rim, if tier == 4 { "1.5" } else { "1.2" }, emblem(tier), name = m.name
    )
}

/// The large medal after a run, inside a ring that shows the accuracy.
pub fn hero_medal(tier: i32, accuracy: f64, accent: &str) -> String {
    let tier = tier.clamp(0, 4) as usize;
    let m = &METALS[tier];
    let round = std::f64::consts::TAU * 32.0;
    let name = match tier {
        0 => "Unplayed medal".to_string(),
        _ => format!("{} medal, {}% accuracy", m.name, crate::score::round(accuracy) as i32),
    };
    format!(
        "<div class=\"medal-badge medal-badge-hero medal-tier-{tier}\" role=\"img\" aria-label=\"{name}\" \
         data-testid=\"medal-badge-hero\" data-tier=\"{tier}\">\
         <svg width=\"72\" height=\"72\" viewBox=\"0 0 76 76\" fill=\"none\" aria-hidden=\"true\" class=\"medal-hero-svg\">\
         <circle cx=\"38\" cy=\"38\" r=\"32\" stroke=\"var(--border-strong, rgba(142, 118, 108, 0.35))\" stroke-width=\"4.5\" opacity=\"0.45\"/>\
         <circle cx=\"38\" cy=\"38\" r=\"32\" stroke=\"{accent}\" stroke-width=\"4.5\" stroke-linecap=\"round\" stroke-dasharray=\"{}\" \
         stroke-dashoffset=\"{}\" transform=\"rotate(-90 38 38)\" class=\"medal-hero-ring\"/>\
         <circle cx=\"38\" cy=\"38\" r=\"25.5\" fill=\"{}\" stroke=\"{}\" stroke-width=\"{}\"/>\
         <path d=\"M19 30 A21 21 0 0 1 57 30 A25 18 0 0 0 19 30 Z\" fill=\"{}\" opacity=\"{}\"/>\
         <g transform=\"translate(14 14) scale(2)\">{}</g></svg></div>",
        N(round),
        N(round * (1.0 - accuracy.clamp(0.0, 100.0) / 100.0)),
        m.back,
        m.rim,
        if tier == 4 { "1.8" } else { "1.3" },
        m.shine,
        if tier >= 3 { "0.35" } else { "0.22" },
        emblem(tier)
    )
}

/// What the choir did this week: one pane per voice, brighter with every run. Four runs fill it.
pub fn rose(counts: [i32; 4], highlight: Option<Part>, dark: bool) -> String {
    let quiet: Vec<&str> = PARTS.iter().filter(|p| counts[**p as usize] <= 0).map(|p| p.name()).collect();
    let status = match quiet.as_slice() {
        [] => "All 4 parts rehearsing!".to_string(),
        [_, _, _, _] => "Sing a run to light your section".to_string(),
        [one] => format!("Waiting on {one}"),
        [first @ .., last] => format!("Waiting on {} & {last}", first.join(", ")),
    };
    // A quarter ring around twelve o'clock.
    let pane = |outer: f64| {
        let (a, b) = (19.0 * std::f64::consts::FRAC_1_SQRT_2, outer * std::f64::consts::FRAC_1_SQRT_2);
        format!(
            "M{a0} {a0}L{b0} {b0}A{o} {o} 0 0 1 {b1} {b0}L{a1} {a0}A19 19 0 0 0 {a0} {a0}Z",
            a0 = N(80.0 - a), b0 = N(80.0 - b), a1 = N(80.0 + a), b1 = N(80.0 + b), o = N(outer)
        )
    };
    let full = pane(64.0);
    let mut panes = String::new();
    for (part, turn, x, y) in [
        (Part::Soprano, 0, 80, 43),
        (Part::Alto, 270, 39, 84),
        (Part::Tenor, 90, 121, 84),
        (Part::Bass, 180, 80, 125),
    ] {
        let tint = theme::tint(part, dark);
        let count = counts[part as usize];
        let (lit, fill) = (count > 0, (count.max(0) as f64 / 4.0).sqrt().min(1.0));
        let mine = highlight == Some(part);
        let glow = if lit {
            let d = pane(19.0 + 45.0 * fill);
            format!("<path d=\"{d}\" fill=\"{}\" fill-opacity=\"{}\"/>", tint.main, N(0.36 + 0.56 * fill))
        } else {
            String::new()
        };
        let ring = if mine {
            format!("<path d=\"{full}\" fill=\"none\" stroke=\"{}\" stroke-width=\"2.4\" class=\"rose-window-petal-ring\"/>", tint.main)
        } else {
            String::new()
        };
        panes += &format!(
            "<g class=\"rose-window-petal rose-window-petal-{}{}\" data-testid=\"rose-petal-{}\" data-fill-ratio=\"{}\">\
             <g transform=\"rotate({turn} 80 80)\">\
             <path d=\"{full}\" fill=\"{}\" stroke=\"var(--border-strong, rgba(142, 118, 108, 0.45))\" stroke-width=\"1.5\"/>{glow}\
             <path d=\"M 55 55 Q 80 18 105 55\" stroke=\"{}\" stroke-width=\"1\" opacity=\"{}\" fill=\"none\"/>{ring}</g>\
             <text x=\"{x}\" y=\"{y}\" text-anchor=\"middle\" font-size=\"12\" font-weight=\"700\" fill=\"{}\" opacity=\"{}\">{}</text></g>",
            if lit { "active" } else { "quiet" },
            if mine { " rose-window-petal-highlight" } else { "" },
            part.name().to_ascii_lowercase(),
            Decimal(fill, 3, false),
            if lit { tint.soft } else { "var(--bg-card, rgba(255, 253, 249, 0.45))" },
            if lit { "#FFFFFF" } else { tint.border },
            if lit { "0.42" } else { "0.38" },
            if fill >= 0.65 { "#FFFFFF" } else { tint.main },
            if lit { "0.96" } else { "0.62" },
            &part.name()[..1],
        );
    }
    let all = quiet.is_empty();
    let middle = if all {
        "<circle cx=\"80\" cy=\"80\" r=\"22\" fill=\"#F2C955\" opacity=\"0.28\"/>\
         <circle cx=\"80\" cy=\"80\" r=\"19\" fill=\"#E0B96B\" stroke=\"#FFF2BE\" stroke-width=\"1.8\"/>\
         <path d=\"M80 67 L83.2 76.8 L93 80 L83.2 83.2 L80 93 L76.8 83.2 L67 80 L76.8 76.8 Z\" fill=\"#FFF7D6\"/>\
         <circle cx=\"80\" cy=\"80\" r=\"3.4\" fill=\"#B88416\"/>"
            .to_string()
    } else {
        format!(
            "<circle cx=\"80\" cy=\"80\" r=\"19\" fill=\"var(--bg-card-solid, #fffdf9)\" \
             stroke=\"var(--border-strong, rgba(142, 118, 108, 0.48))\" stroke-width=\"1.8\"/>\
             <text x=\"80\" y=\"84\" text-anchor=\"middle\" font-size=\"11\" font-weight=\"700\" fill=\"var(--ink-muted, #5b6075)\">{}/4</text>",
            4 - quiet.len()
        )
    };
    format!(
        "<div class=\"rose-window{}\" data-testid=\"rose-window\" data-all-four-active=\"{all}\">\
         <svg width=\"136\" height=\"136\" viewBox=\"0 0 160 160\" fill=\"none\" role=\"img\" \
         aria-label=\"Choir rose window: {}\" class=\"rose-window-svg\">\
         <circle cx=\"80\" cy=\"80\" r=\"70\" fill=\"var(--bg-linen, rgba(142, 118, 108, 0.08))\" \
         stroke=\"var(--border-strong, rgba(142, 118, 108, 0.42))\" stroke-width=\"2\"/>\
         <circle cx=\"80\" cy=\"80\" r=\"65.5\" stroke=\"var(--brass, #8e6e33)\" stroke-width=\"0.9\" opacity=\"{}\"/>{panes}\
         <g class=\"rose-window-rosette{}\" data-testid=\"rose-window-rosette\">{middle}</g></svg></div>",
        if all { " rose-window-complete" } else { "" },
        crate::html::Esc(&status),
        if all { "0.75" } else { "0.35" },
        if all { " rose-window-rosette-active" } else { "" },
    )
}
