//! The page as HTML. The host compares it with what is on screen and changes only what differs.
//!
//! `data-do` names what a click does, `data-in` an input, `data-drag` what follows the pointer,
//! `data-size` what reports its size. `data-keep` marks what the host changes itself, and `data-h`
//! something whose contents stay as they are while the value stays the same.
use crate::app::*;
use crate::dial;
use crate::engrave::{engrave, format_verse_preview, Options};
use crate::grade;
use crate::html::{when, Esc, N};
use crate::icons::*;
use crate::player::{Status, MODES};
use crate::score::*;
use crate::session::{View, VIEWS};
use crate::sheet;
use crate::theme::{tint, Tint};
use crate::touch::Timbre;
use std::fmt::Write;

macro_rules! put {
    ($out:expr, $($t:tt)*) => { { let _ = write!($out, $($t)*); } };
}


fn close(label: &str) -> String {
    format!(
        "<button type=\"button\" class=\"btn btn-ghost btn-icon-round\" aria-label=\"{label}\" data-do=\"close\">✕</button>"
    )
}

fn dismiss(label: &str) -> String {
    format!("<button type=\"button\" class=\"modal-backdrop-dismiss\" aria-label=\"{label}\" data-do=\"close\"></button>")
}

fn byline(song: Option<&Song>) -> String {
    let parts = song.map(|s| [s.tune.as_deref(), s.composer.as_deref()]).unwrap_or_default();
    let known: Vec<&str> = parts.into_iter().flatten().filter(|t| !t.is_empty()).collect();
    known.join(" · ")
}

/// A line of text in a `span`, or nothing.
fn line(class: &str, text: &str) -> String {
    if text.is_empty() { String::new() } else { format!("<span class=\"{class}\">{}</span>", Esc(text)) }
}

pub fn page(app: &mut App) -> String {
    let dark = app.dark;
    let mut out = String::with_capacity(16_000);
    if app.no_webgl {
        let [a, b] = [app.session.part, app.session.part.beside()[0]].map(|p| tint(p, dark).glow);
        put!(out, "<div class=\"acoustic-aura-layer acoustic-aura-fallback\" aria-hidden=\"true\" style=\"--aura-primary:{a};--aura-secondary:{b}\"></div>");
    } else {
        out.push_str("<canvas data-keep data-aura width=\"1\" height=\"1\" class=\"acoustic-aura-layer\"></canvas>");
    }
    let key = app.stage.as_ref().map_or("home".to_string(), |s| format!("stage:{}", s.slug));
    put!(out, "<div data-k=\"{}\" class=\"view-stage-transition\">", Esc(&key));
    if app.stage.is_some() {
        stage(&mut out, app);
    } else {
        home(&mut out, app);
    }
    out.push_str("</div>");
    out
}

/// The opening bars of a song. The host keeps the picture it has, so it is sent only once.
fn thumb(app: &mut App, slug: &str, title: &str, place: &str) -> String {
    let part = app.session.part;
    let Some(score) = app.score(slug) else {
        return "<div class=\"sheet-thumb-frame sheet-thumb-loading\" role=\"status\"><div class=\"sheet-thumb-staff-lines\">\
                <span></span><span></span><span></span><span></span><span></span></div>\
                <span class=\"sheet-thumb-caption\">Loading score…</span></div>"
            .into();
    };
    let look = format!("{place}/{slug}/{}/{}", part.name(), app.dark);
    let mut out = String::new();
    put!(out, "<div class=\"sheet-thumb-frame\" data-h=\"{0}\" data-testid=\"sheet-thumb-{1}-{2}\">", Esc(&look), Esc(slug), part.name());
    if app.is_new(&look) {
        let options = Options {
            thumbnail: true, part, grand: false, verse: None, verse_only: false, max_beats: None,
            width: 320.0, repeat_end: false,
        };
        let e = engrave(&score, &options);
        put!(
            out,
            "<svg class=\"sheet-thumb-svg\" viewBox=\"0 0 {} {}\" role=\"img\" aria-label=\"{} — {} sheet music preview\" \
             preserveAspectRatio=\"xMidYMid meet\">{}</svg>",
            N(e.width), N(e.height), Esc(title), part.name(), sheet::draw(&e, part, app.dark, true, None)
        );
    }
    out.push_str("</div>");
    out
}

fn home(out: &mut String, app: &mut App) {
    let (part, dark) = (app.session.part, app.dark);
    let colors = tint(part, dark);
    put!(
        out,
        "<main class=\"home-shell\"><header class=\"home-header\"><div class=\"brand-lockup\">\
         <img src=\"/brand/saint-pauls-cross.png\" alt=\"Choirdio\" class=\"brand-logo\" data-testid=\"brand-logo\">\
         <h1 class=\"brand-title\">Choirdio</h1></div><div class=\"home-header-actions\">\
         <a href=\"https://github.com/tommyyzhao/choir-dio\" target=\"_blank\" rel=\"noopener noreferrer\" \
         class=\"btn btn-icon-round github-repo-btn\" aria-label=\"View source on GitHub\" title=\"View source on GitHub\" \
         data-testid=\"github-repo-link\">{}</a>\
         <button type=\"button\" class=\"btn btn-icon-round theme-tone-btn\" aria-label=\"{}\" title=\"{}\" \
         data-testid=\"theme-tone-toggle\" data-do=\"tone\">{}</button></div></header>",
        icon(GITHUB, 18, ""),
        if dark { "Switch to Sunlit Stained Glass light theme" } else { "Switch to Stained-Glass Caustics dark theme" },
        if dark { "Light theme" } else { "Dark theme" },
        icon(if dark { SUN } else { MOON }, 18, ""),
    );
    put!(
        out,
        "<section class=\"part-picker-bar\" aria-label=\"Voice part\"><fieldset class=\"liquid-part-picker\" \
         aria-label=\"Voice part\" style=\"--active-idx:{};--active-color:{main};--active-glow:{glow}\">\
         <div class=\"liquid-part-grid\"><div class=\"liquid-part-lens-track\" aria-hidden=\"true\">\
         <span class=\"liquid-part-lens\" style=\"background:{main};box-shadow:0 6px 18px {glow}, inset 0 1px 0 rgba(255, 255, 255, 0.42)\">\
         </span></div>",
        part as usize, main = colors.main, glow = colors.glow
    );
    for p in PARTS {
        let on = p == part;
        let color = if on { String::new() } else { format!(" style=\"color:{}\"", tint(p, dark).main) };
        put!(
            out,
            "<button type=\"button\" class=\"liquid-part-btn{}\" aria-pressed=\"{on}\" aria-label=\"{name}\" \
             data-testid=\"home-preferred-part-{name}\" data-do=\"part {name}\"{color}>{}\
             <span class=\"liquid-part-text\"><span class=\"liquid-part-name\">{name}</span></span></button>",
            when(on, " liquid-part-btn-active"),
            critter(p, 28, if on { Mood::Active } else { Mood::Idle }),
            name = p.name()
        );
    }
    out.push_str("</div></fieldset></section>");
    if let Some(error) = &app.error {
        put!(out, "<div class=\"empty-card\" role=\"status\">{}</div>", Esc(error));
    }

    out.push_str("<section aria-labelledby=\"this-sunday-heading\"><div data-area=\"pulse\" class=\"sunday-header-row\"><div class=\"sunday-heading-group\">");
    match &app.service {
        Some(s) => put!(
            out,
            "<h2 id=\"this-sunday-heading\" class=\"section-heading\">This Sunday · {}</h2>\
             <time class=\"section-meta\" datetime=\"{}\">{}</time>",
            Esc(&s.label), Esc(&s.date), short_date(&s.date)
        ),
        None => out.push_str("<h2 id=\"this-sunday-heading\" class=\"section-heading\">This Sunday</h2>"),
    }
    let open = app.home.open;
    put!(
        out,
        "</div><button type=\"button\" class=\"pulse-inline{}\" aria-expanded=\"{open}\" aria-controls=\"community-pulse-popover\" \
         aria-label=\"{}\" data-testid=\"community-pulse\" data-do=\"pulse\" data-hover=\"pulse\"><div class=\"pulse-dots-row\">",
        when(open, " pulse-inline-open"),
        Esc(&app.pulse_text())
    );
    for p in PARTS {
        put!(
            out,
            "<span class=\"pulse-dot-item\"><span class=\"pulse-dot\" style=\"background:{}\" aria-hidden=\"true\"></span><span>{}</span></span>",
            tint(p, dark).main, app.counts[p as usize]
        );
    }
    out.push_str(
        "</div><svg class=\"pulse-chevron\" width=\"12\" height=\"12\" viewBox=\"0 0 12 12\" fill=\"none\" aria-hidden=\"true\">\
         <path d=\"M3 4.5L6 7.5L9 4.5\" stroke=\"currentColor\" stroke-width=\"1.6\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/></svg></button>",
    );
    if open {
        put!(
            out,
            "<section id=\"community-pulse-popover\" class=\"pulse-popover\" aria-label=\"Weekly section rehearsal breakdown\" \
             data-testid=\"community-pulse-popover\" data-hover=\"pulse\">{}<div class=\"pulse-popover-sections\">",
            rose(app.counts, app.last_part, dark)
        );
        for p in PARTS {
            let (mine, colors) = (p == part, tint(p, dark));
            let back = if mine { format!(" style=\"background:{}\"", colors.soft) } else { String::new() };
            put!(
                out,
                "<div class=\"pulse-popover-chip{}\"{back}><span class=\"pulse-popover-icon\" style=\"color:{}\">{}</span>\
                 <span class=\"pulse-popover-part\">{}</span><span class=\"pulse-popover-count\">{}</span></div>",
                when(mine, " pulse-popover-row-mine"), colors.main, critter(p, 18, Mood::Idle), p.name(), app.counts[p as usize]
            );
        }
        out.push_str("</div></section>");
    }
    out.push_str("</div>");

    let entries = app.service.as_ref().map(|s| s.songs.clone()).unwrap_or_default();
    if entries.is_empty() {
        put!(out, "<div class=\"empty-card\">{}</div>", if app.loading { "Loading…" } else { "No active service set yet." });
    } else {
        out.push_str("<div class=\"song-list\" data-testid=\"sunday-song-list\">");
        for e in &entries {
            let song = e.song.as_ref();
            let role = line("song-role-badge", e.role());
            let title = song.map_or(e.slug.as_str(), |s| &s.title);
            card(out, app, &e.slug, title, &role, &line("song-subtitle", &byline(song)), Some(colors));
        }
        out.push_str("</div>");
    }

    let searching = !app.home.query.trim().is_empty();
    let found = app.found();
    out.push_str("</section><section aria-labelledby=\"archive-heading\"><div class=\"section-heading-row\" style=\"margin-bottom:10px\"><h2 id=\"archive-heading\" class=\"section-heading\">Library</h2>");
    if searching || !found.is_empty() {
        let count = if app.home.searching { "…".into() } else { found.len().to_string() };
        put!(out, "<span class=\"section-meta\">{count}</span>");
    }
    put!(
        out,
        "</div><div class=\"search-field\" style=\"margin-bottom:12px\">{}<input type=\"search\" class=\"search-input search-input-with-icon\" \
         placeholder=\"Search library…\" aria-label=\"Search library\" data-testid=\"archive-search-input\" data-in=\"search\" value=\"{}\"></div>",
        icon(SEARCH, 16, "search-field-icon"), Esc(&app.home.query)
    );
    if searching && found.is_empty() {
        put!(out, "<div class=\"empty-card\">No matches for \"{}\".</div>", Esc(app.home.query.trim()));
    } else if !found.is_empty() {
        out.push_str("<div class=\"song-list\" data-testid=\"archive-song-list\">");
        for s in &found {
            let mut more = line("song-subtitle", &byline(Some(s)));
            if let Some(services) = s.services.as_deref().filter(|t| !t.is_empty()) {
                put!(more, "<span class=\"song-subtitle\" data-testid=\"archive-song-services-{}\">{}</span>", Esc(&s.slug), Esc(services));
            }
            card(out, app, &s.slug, &s.title, "", &more, None);
        }
        out.push_str("</div>");
    }
    out.push_str("</section></main>");
}

fn card(out: &mut String, app: &mut App, slug: &str, title: &str, role: &str, more: &str, sunday: Option<&Tint>) {
    let part = app.session.part;
    let (slug_, title_) = (Esc(slug), Esc(title));
    let (kind, look) = match sunday {
        Some(t) => ("sunday-song", format!(" song-card-sunday\" style=\"--card-glow:{}", t.glow)),
        None => ("archive-song", String::new()),
    };
    put!(
        out,
        "<article class=\"song-card{look}\" data-testid=\"{kind}-{slug_}\"><div class=\"song-card-top\">\
         <button type=\"button\" class=\"song-card-main\" data-do=\"song {slug_}\">{role}<span class=\"song-title\">{title_}</span>{more}</button>"
    );
    let (tier, best) = (app.session.tier(slug, part), app.session.best(slug, part));
    if tier >= 1 || best.is_some() {
        out.push_str("<div class=\"song-card-badges\">");
        if tier >= 1 {
            out.push_str(&medal(tier));
        }
        if let Some(best) = best {
            put!(out, "<span class=\"best-badge\" title=\"Personal best\">{}%</span>", round(best) as i32);
        }
        out.push_str("</div>");
    }
    put!(
        out,
        "</div><button type=\"button\" class=\"sheet-thumb-trigger\" aria-label=\"Practice {title_} as {}\" data-do=\"song {slug_}\">{}</button></article>",
        part.name(), thumb(app, slug, title, kind)
    );
}

const VIEW_NAMES: [&str; 3] = ["Both", "Sheet", "Pitch"];
const MODE_NAMES: [&str; 4] = ["Only me", "Mostly me", "Everyone", "Others"];

fn segment(out: &mut String, on: bool, test: &str, action: &str, label: &str) {
    put!(
        out,
        "<button type=\"button\" class=\"segmented-item{}\" aria-pressed=\"{on}\" data-testid=\"{test}\" data-do=\"{action}\">{label}</button>",
        when(on, " segmented-item-active")
    );
}

/// One of the square buttons under the stage.
#[allow(clippy::too_many_arguments)]
fn dock(out: &mut String, class: &str, attrs: &str, label: &str, title: &str, test: &str, action: &str, inside: &str, text: &str) {
    put!(
        out,
        "<button type=\"button\" class=\"btn btn-dock{class}\"{attrs} aria-label=\"{label}\" title=\"{title}\" \
         data-testid=\"{test}\" data-do=\"{action}\">{inside}<span class=\"dock-label\">{text}</span></button>"
    );
}

fn stage(out: &mut String, app: &mut App) {
    let dark = app.dark;
    let part = app.session.part;
    let colors = tint(part, dark);
    let view = app.session.view();
    let status = app.player.status();
    let sounding = matches!(status, Status::Playing | Status::CountingIn);
    let verse = app.player.verse();
    let title = app.title();
    let sheet_id = app.stage.as_ref().filter(|_| view != View::Pitch).map(|s| s.sheet_id.clone()).unwrap_or_default();
    let new_sheet = app.is_new(&sheet_id);
    let Some(st) = &app.stage else { return };
    let score = st.score.as_deref();
    let verses = score.is_some_and(|s| s.strophic && s.verses.len() > 1);
    let (bpm, usual) = (app.bpm(), app.usual_bpm());

    put!(
        out,
        "<main class=\"stage-shell\" data-testid=\"stage-view\"><header class=\"stage-topbar\" data-testid=\"stage-topbar\">\
         <button type=\"button\" class=\"btn btn-ghost btn-icon-round\" aria-label=\"Back to songs\" data-testid=\"back-home-btn\" data-do=\"home\">{}</button>\
         <button type=\"button\" class=\"song-picker-trigger\" aria-haspopup=\"dialog\" aria-expanded=\"{}\" \
         aria-label=\"Switch song, current song {title}\" data-testid=\"song-switcher\" data-do=\"picker\">\
         <span class=\"song-picker-trigger-title\">{title}</span>{}</button>\
         <fieldset class=\"segmented-track stage-views\" aria-label=\"View\">",
        icon(BACK, 18, ""), st.picker.is_some(), icon(CHEVRON_DOWN, 16, "song-picker-trigger-chevron"), title = Esc(&title)
    );
    for (v, label) in VIEWS.into_iter().zip(VIEW_NAMES) {
        let name = v.name();
        segment(out, v == view, &format!("view-mode-{name}"), &format!("view {name}"), label);
    }
    let mut chips = String::from("Settings");
    if verses {
        put!(chips, ", verse {verse}");
    }
    if bpm != usual {
        put!(chips, ", {bpm} BPM");
    }
    put!(out, "</fieldset><button type=\"button\" class=\"stage-chip\" aria-label=\"{chips}\" title=\"Settings\" data-testid=\"settings-trigger\" data-do=\"settings\">");
    if verses {
        put!(out, "<span data-testid=\"stage-verse-badge\">V{verse}</span>");
    }
    if bpm != usual {
        put!(out, "<span data-testid=\"bpm-display\">{bpm} BPM</span>");
    }
    put!(out, "{}</button></header>", icon(SETTINGS, 17, ""));

    let mic = &app.mic;
    let note = |out: &mut String, test: &str, text: &str, more: &str, label: &str, action: &str| {
        let button = format!("<button type=\"button\" class=\"btn btn-ghost\" aria-label=\"{label}\" data-do=\"{action}\">✕</button>");
        let buttons = if more.is_empty() { button } else { format!("<div class=\"bleed-banner-actions\">{more}{button}</div>") };
        put!(out, "<div class=\"bleed-banner\" role=\"status\" data-testid=\"{test}\"><span>{text}</span>{buttons}</div>");
    };
    if mic.state == Mic::Blocked && !mic.blocked_seen {
        note(out, "mic-blocked-banner", "Microphone blocked. Allow it in your browser settings.", "",
            "Dismiss microphone permission notice", "blocked-seen");
    }
    if mic.state == Mic::On && mic.silent && !mic.silent_seen {
        let name = if mic.label.is_empty() { "this microphone" } else { &mic.label };
        let text = format!(
            "No sound from <strong>{}</strong>. Allow your browser in System Settings, Privacy &amp; Security, Microphone, then quit and reopen it.",
            Esc(name)
        );
        note(out, "mic-silent-banner", &text,
            "<button type=\"button\" class=\"btn btn-ghost bleed-banner-action\" data-do=\"settings\">Change mic</button>",
            "Dismiss silent microphone notice", "silent-seen");
    }
    if app.hint_visible() {
        note(out, "bleed-hint-banner", "Your mic hears the speakers. Try headphones.", "", "Dismiss speaker bleed hint", "hint-seen");
    }

    put!(
        out,
        "<section class=\"stage-workspace-frame\" aria-label=\"Rehearsal stage\"><div class=\"stage-workspace stage-workspace-{}\" data-testid=\"stage-workspace\">",
        view.name()
    );
    if view != View::Pitch {
        out.push_str(
            "<section class=\"sheet-stage-panel\" aria-label=\"Sheet music score\" data-testid=\"sheet-music-stage\">\
             <div data-size=\"sheet\" class=\"sheet-stage-scroll\">",
        );
        match (&st.sheet, score) {
            (Some(s), Some(score)) => {
                put!(
                    out,
                    "<button type=\"button\" class=\"sheet-stage-interactive\" data-h=\"{}\" data-do=\"sheet\" \
                     aria-label=\"{} score highlighting {}. Tap a measure or a word to jump there, or use arrow keys.\">",
                    st.sheet_id, Esc(&score.title), part.name()
                );
                if new_sheet {
                    let size = format!("viewBox=\"0 0 {} {}\" aria-hidden=\"true\"", N(s.width), N(s.height));
                    put!(
                        out,
                        "<svg class=\"sheet-stage-svg\" {size}>{}</svg><svg class=\"sheet-stage-overlay\" {size}>{}</svg>",
                        sheet::draw(s, part, dark, false, app.player.config.range),
                        sheet::overlay(s, part, dark, st.shown_beat)
                    );
                }
                out.push_str("</button>");
            }
            _ if st.error.is_some() => {}
            _ => out.push_str("<div class=\"sheet-stage-empty\">Loading sheet music…</div>"),
        }
        out.push_str("</div></section>");
    }
    // Bottom to top: score and sung ink, which scroll together, fixed labels, marker, input.
    put!(
        out,
        "<div data-size=\"roll\" class=\"stage-canvas-wrap{}\"><div class=\"stage-scroll\" data-keep>\
         <canvas class=\"stage-canvas-layer\" data-testid=\"pitch-roll-canvas\"></canvas><canvas class=\"stage-canvas-layer\"></canvas></div>\
         <canvas data-keep class=\"stage-canvas-layer\" style=\"width:100%\"></canvas>\
         <span data-keep hidden aria-hidden=\"true\" class=\"pitch-marker\" style=\"left:28%\"><span class=\"octave-tag\"></span></span>\
         <canvas data-keep data-drag=\"roll\" class=\"stage-canvas\" aria-label=\"Pitch guide rehearsal stage\"></canvas>",
        when(view == View::Sheet, " stage-pane-hidden")
    );
    if let Some(error) = &st.error {
        put!(out, "<div data-k=\"error\" class=\"scrub-chip\" role=\"alert\">{}</div>", Esc(error));
    } else if score.is_none() {
        out.push_str("<div data-k=\"loading\" class=\"scrub-chip\" role=\"status\">Loading score…</div>");
    }
    if let Some(label) = &st.scrub {
        put!(out, "<div class=\"scrub-chip\" data-testid=\"scrub-preview\">{label}</div>");
    }
    if let Some(text) = st.toast {
        put!(out, "<div data-k=\"toast\" class=\"stage-status-toast\" role=\"status\">{text}</div>");
    }

    out.push_str("</div></div></section><section class=\"stage-dock\" aria-label=\"Rehearsal Controls\"><div class=\"dock-row\"><fieldset class=\"segmented-track dock-parts\" aria-label=\"Your voice\">");
    for p in PARTS {
        let (on, name, main) = (p == part, p.name(), tint(p, dark).main);
        let look = if on { format!("background:{main};color:#ffffff") } else { format!("color:{main}") };
        put!(
            out,
            "<button type=\"button\" class=\"segmented-item\" style=\"{look}\" aria-pressed=\"{on}\" aria-label=\"{name}\" title=\"{name}\" \
             data-testid=\"my-part-{name}\" data-do=\"part {name}\">{}<span class=\"dock-part-rest\">{}</span></button>",
            &name[..1], &name[1..]
        );
    }
    out.push_str("</fieldset>");
    let looped = app.player.config.range.is_some();
    dock(out, when(looped, " btn-brass-active"), &format!(" aria-pressed=\"{looped}\""), "Loop phrase", "Loop phrase (L)",
        "phrase-loop-btn", "loop", &icon(LOOP, 18, ""), "Loop");
    let on = mic.state == Mic::On;
    let attention = when(matches!(mic.state, Mic::Asking | Mic::Blocked), "<span class=\"mic-dot\" aria-hidden=\"true\"></span>");
    dock(out, if on { " btn-active" } else { " mic-off" }, &format!(" aria-pressed=\"{on}\""), "Microphone",
        if on { "Turn microphone off" } else { "Turn microphone on" }, "mic-toggle-btn", "mic",
        &format!("<span class=\"mic-icon-wrap\">{}{attention}</span>", icon(MIC, 18, "")), "Mic");
    if !sounding {
        let name = &st.first_note;
        dock(out, when(st.cue, " dock-expanded btn-active"), "", format!("Hear starting pitch {name}").trim(),
            format!("Hear your starting pitch {name}").trim(), "starting-pitch-btn", "pitch", &icon(TUNING_FORK, 18, ""),
            if name.is_empty() { "Pitch" } else { name });
    }
    if status == Status::Paused {
        dock(out, "", "", "Restart song", "Restart (R)", "restart-btn", "restart", &icon(RESTART, 18, ""), "Restart");
    }
    out.push_str("</div><div class=\"dock-row\"><fieldset class=\"segmented-track dock-mix\" aria-label=\"Who you hear\">");
    for (m, label) in MODES.into_iter().zip(MODE_NAMES) {
        let name = m.name();
        segment(out, m == app.session.mode(), &format!("scaffold-{name}"), &format!("mix {name}"), label);
    }
    put!(
        out,
        "</fieldset><button type=\"button\" class=\"btn btn-primary btn-play\" style=\"background:{}\" aria-label=\"{}\" \
         data-testid=\"play-pause-btn\" data-do=\"play\">{}</button></div></section>",
        colors.main, if sounding { "Pause" } else { "Play" }, icon(if sounding { PAUSE } else { PLAY }, 20, "")
    );

    if st.settings {
        settings(out, app);
    } else if st.recap.is_some() {
        recap(out, app);
    } else if let Some(query) = st.picker.clone() {
        picker(out, app, &query);
    }
    out.push_str("</main>");
}

fn picker(out: &mut String, app: &mut App, query: &str) {
    let service = app.service.as_ref().map(|s| (s.label.clone(), s.date.clone()));
    let (sunday, library) = app.tiles(query);
    let about = service.as_ref().map_or(String::new(), |(label, date)| {
        format!("<p class=\"hint-text\" style=\"margin:2px 0 0\">{} · {}</p>", Esc(label), Esc(date))
    });
    put!(
        out,
        "<div data-k=\"picker\" class=\"modal-backdrop modal-backdrop-center\">{}<section class=\"song-picker-panel\" role=\"dialog\" \
         aria-label=\"Choose a song\" data-testid=\"song-picker-modal\"><div class=\"song-picker-header\"><div>\
         <h2 class=\"sheet-title\">Choose a Song</h2>{about}</div>{}</div><div class=\"search-field\">{}\
         <input type=\"search\" class=\"search-input search-input-with-icon\" placeholder=\"Filter songs, tunes, composers…\" \
         aria-label=\"Filter songs\" data-testid=\"song-picker-search\" data-in=\"filter\" value=\"{}\"></div><div class=\"song-picker-scroll\">",
        dismiss("Close song picker"), close("Close song picker"), icon(SEARCH, 16, "search-field-icon"), Esc(query)
    );
    let first = service.map_or("This Sunday".to_string(), |(label, _)| format!("This Sunday · {label}"));
    for (name, tiles) in [(first.as_str(), &sunday), ("Library", &library)] {
        if tiles.is_empty() {
            continue;
        }
        put!(out, "<div data-k=\"{0}\" class=\"song-picker-group\"><span class=\"setting-label\">{0}</span><div class=\"song-picker-grid\">", Esc(name));
        for t in tiles {
            tile(out, app, t, name);
        }
        out.push_str("</div></div>");
    }
    if sunday.is_empty() && library.is_empty() {
        put!(out, "<div class=\"empty-card\">No songs match \"{}\".</div>", Esc(query.trim()));
    }
    out.push_str("</div></section></div>");
}

fn tile(out: &mut String, app: &mut App, t: &Tile, group: &str) {
    let part = app.session.part;
    let colors = tint(part, app.dark);
    let slug = Esc(&t.slug);
    let current = app.stage.as_ref().is_some_and(|s| s.slug == t.slug);
    let look = if current { format!("\" style=\"background:{}\" aria-current=\"true", colors.soft) } else { String::new() };
    let badge = if current {
        format!("<span class=\"song-current-badge\" style=\"background:{};color:{}\">Current</span>", colors.soft, colors.main)
    } else {
        String::new()
    };
    let (tier, best) = (app.session.tier(&t.slug, part), app.session.best(&t.slug, part));
    let result = match best {
        _ if tier >= 1 => medal(tier),
        Some(best) => format!("<span class=\"best-badge\">{}%</span>", round(best) as i32),
        None => String::new(),
    };
    let bpm = t.bpm.map_or(String::new(), |b| format!("<span class=\"song-picker-bpm-chip\">{} BPM</span>", round(b) as i32));
    put!(
        out,
        "<button type=\"button\" class=\"song-picker-tile{}{look}\" data-testid=\"song-picker-tile-{slug}\" data-do=\"song {slug}\">\
         <div class=\"song-picker-tile-head\"><div class=\"song-picker-tile-meta\"><div class=\"song-picker-tile-badges\">{}{badge}</div>\
         <span class=\"song-picker-tile-title\">{}</span>{}</div><div class=\"song-picker-tile-right\">{result}{bpm}</div></div>{}</button>",
        when(current, " song-picker-tile-active"),
        line("song-role-badge", &t.role), Esc(&t.title), line("song-picker-tile-sub", &t.about),
        thumb(app, &t.slug, &t.title, group)
    );
}

fn switch(out: &mut String, label: &str, on: bool, action: &str) {
    put!(
        out,
        "<label class=\"switch-row\">{label}<input type=\"checkbox\" role=\"switch\" aria-checked=\"{on}\"{} data-in=\"{action}\"></label>",
        when(on, " checked")
    );
}

fn settings(out: &mut String, app: &App) {
    let Some(st) = &app.stage else { return };
    let (bpm, usual) = (app.bpm(), app.usual_bpm());
    put!(
        out,
        "<div data-k=\"settings\" class=\"modal-backdrop\" style=\"background:rgba(16, 17, 25, 0.24);align-items:flex-start;justify-content:flex-end\">\
         {}<div class=\"popover-panel\" role=\"dialog\" aria-label=\"Settings\" data-testid=\"settings-popover\"><div class=\"sheet-header\">\
         <h2 class=\"sheet-title\">Settings</h2>{}</div><div class=\"setting-group\"><div class=\"setting-label-row\"><span class=\"setting-label\">Tempo</span>",
        dismiss("Close settings"), close("Close settings")
    );
    if bpm != usual {
        put!(out, "<button type=\"button\" class=\"bpm-reset-btn\" data-testid=\"bpm-reset-btn\" data-do=\"tempo-reset\">Reset to {usual}</button>");
    }
    out.push_str("</div>");
    dial(out, &st.dial, bpm, usual);
    out.push_str("</div>");

    if let Some(score) = &st.score {
        if score.strophic && score.verses.len() > 1 {
            out.push_str("<div data-k=\"verses\" class=\"setting-group\"><span class=\"setting-label\">Verse</span><fieldset class=\"settings-verse-list\" aria-label=\"Verses\">");
            for v in &score.verses {
                let (n, on) = (v.number, v.number == app.player.verse());
                let words = if score.lyrics { format_verse_preview(v, 5) } else { String::new() };
                put!(
                    out,
                    "<button type=\"button\" class=\"settings-verse-btn{}\" aria-pressed=\"{on}\" aria-label=\"Verse {n}\" data-testid=\"verse-btn-{n}\" \
                     data-do=\"verse {n}\"><span class=\"verse-pill-num\">{n}</span>{}</button>",
                    when(on, " settings-verse-btn-active"), line("verse-pill-snippet", &words)
                );
            }
            out.push_str("</fieldset></div>");
        }
        let sections = app.sections();
        if sections.len() > 1 {
            out.push_str("<div data-k=\"sections\" class=\"setting-group\"><span class=\"setting-label\">Section</span><fieldset class=\"settings-section-pills\" aria-label=\"Sections\">");
            for (phrase, label) in sections {
                let on = st.phrase == phrase;
                put!(
                    out,
                    "<button type=\"button\" class=\"section-pill{}\" aria-pressed=\"{on}\" data-testid=\"section-pill-{phrase}\" data-do=\"section {phrase}\">{}</button>",
                    when(on, " section-pill-active"), Esc(&label)
                );
            }
            out.push_str("</fieldset></div>");
        }
    }

    let timbre = app.session.timbre();
    out.push_str("<div class=\"setting-group\"><span class=\"setting-label\">Instrument</span><fieldset class=\"segmented-track\" aria-label=\"Instrument\">");
    for (t, label) in [(Timbre::Piano, "Grand piano"), (Timbre::Organ, "Church organ")] {
        let name = t.name();
        segment(out, t == timbre, &format!("timbre-{name}"), &format!("timbre {name}"), label);
    }
    out.push_str("</fieldset></div><div>");
    switch(out, "Count-in", app.session.count_in(), "count-in");
    switch(out, "Repeat song", app.player.config.repeat, "repeat");
    switch(out, "Show all voices", app.session.wide(), "wide");
    out.push_str("</div>");

    let mic = &app.mic;
    if !mic.devices.is_empty() || !mic.label.is_empty() {
        put!(
            out,
            "<div data-k=\"mic\" class=\"setting-group\"><div class=\"setting-label-row\"><span class=\"setting-label\">Microphone</span>\
             <span class=\"mic-level-meter\" aria-hidden=\"true\" title=\"{}\"><span data-keep class=\"mic-level-meter-fill\" style=\"width:0%\"></span></span></div>",
            if mic.state == Mic::On { "Live microphone input level" } else { "Microphone off" }
        );
        if mic.devices.is_empty() {
            put!(out, "<span class=\"mic-device-readonly\">{}</span>", Esc(&mic.label));
        } else {
            let usual = if mic.label.is_empty() { "System Default".into() } else { format!("System Default ({})", mic.label) };
            put!(
                out,
                "<select class=\"mic-device-select\" aria-label=\"Microphone\" data-testid=\"mic-device-select\" data-in=\"device\"><option value=\"\">{}</option>",
                Esc(&usual)
            );
            for (id, name) in &mic.devices {
                put!(out, "<option value=\"{}\"{}>{}</option>", Esc(id), when(*id == mic.device, " selected"), Esc(name));
            }
            out.push_str("</select>");
        }
        out.push_str("</div>");
    }
    put!(
        out,
        "<a class=\"hint-text\" href=\"/samples/v2/{}/ATTRIBUTION.txt\" target=\"_blank\" rel=\"noopener noreferrer\">Recording credits</a></div></div>",
        timbre.name()
    );
}

fn dial(out: &mut String, d: &dial::Dial, bpm: i32, usual: i32) {
    let nudge = |label: &str, by: i32, off: bool, sign: &str| {
        format!(
            "<button type=\"button\" class=\"bpm-nudge-btn\" aria-label=\"{label} tempo\"{} data-do=\"nudge {by}\">{sign}</button>",
            when(off, " disabled")
        )
    };
    let ring = std::f64::consts::TAU * 66.0;
    let knurl = std::f64::consts::TAU * 49.0 / 24.0 - 1.4;
    put!(
        out,
        "<div class=\"bpm-dial-block\"><div class=\"bpm-dial-row\">{}<div class=\"bpm-dial{}{}\" role=\"slider\" tabindex=\"0\" \
         aria-label=\"Tempo in beats per minute\" aria-valuemin=\"0\" aria-valuemax=\"{}\" aria-valuenow=\"{bpm}\" aria-valuetext=\"{bpm} BPM\" \
         data-testid=\"bpm-dial\" data-area=\"dial\" data-drag=\"dial\"><svg class=\"bpm-dial-svg\" viewBox=\"0 0 148 148\" width=\"148\" height=\"148\" aria-hidden=\"true\">\
         <circle class=\"bpm-dial-halo-track\" cx=\"74\" cy=\"74\" r=\"66\" fill=\"none\" stroke-width=\"3.5\"/>\
         <circle class=\"bpm-dial-halo-fill\" cx=\"74\" cy=\"74\" r=\"66\" fill=\"none\" stroke-width=\"3.5\" stroke-linecap=\"round\" \
         stroke-dasharray=\"{}\" stroke-dashoffset=\"{}\" transform=\"rotate(-90 74 74)\"/>\
         <circle class=\"bpm-dial-default-dot\" cx=\"74\" cy=\"8\" r=\"3\" transform=\"rotate({} 74 74)\"/>\
         <g class=\"bpm-dial-rotor\" style=\"transform:rotate({}deg);transform-origin:74px 74px\"><circle class=\"bpm-dial-body\" cx=\"74\" cy=\"74\" r=\"55\"/>\
         <circle class=\"bpm-dial-knurl\" cx=\"74\" cy=\"74\" r=\"49\" fill=\"none\" stroke-width=\"5\" stroke-dasharray=\"1.4 {}\"/>\
         <circle class=\"bpm-dial-thumb-dot\" cx=\"74\" cy=\"32\" r=\"4.2\"/></g></svg><div class=\"bpm-dial-center\" data-bpm-center=\"true\">",
        nudge("Decrease", -1, bpm <= 0, "−"),
        when(d.turning(), " bpm-dial-dragging"), when(bpm == 0, " bpm-dial-zero"), dial::MAX,
        N(ring), N(ring * (1.0 - dial::arc(bpm))), N(dial::arc(usual) * 360.0), N(d.angle), N(knurl)
    );
    match &d.typing {
        Some(text) => put!(
            out,
            "<div class=\"bpm-dial-input-wrap\"><input type=\"text\" inputmode=\"numeric\" pattern=\"[0-9]*\" class=\"bpm-dial-input\" \
             aria-label=\"Enter tempo in BPM\" data-testid=\"bpm-input\" data-area=\"bpm\" data-in=\"bpm\" value=\"{}\"><span class=\"bpm-dial-unit\">BPM</span></div>",
            Esc(text)
        ),
        None => put!(
            out,
            "<button type=\"button\" class=\"bpm-dial-readout-btn\" title=\"Tap to type exact BPM (0–2000)\" aria-label=\"{bpm} BPM — tap to type exact tempo\" \
             data-do=\"type-bpm\"><strong class=\"bpm-dial-value\" data-testid=\"settings-bpm-value\"><span class=\"bpm-dial-number\">{bpm}</span> \
             <span class=\"bpm-dial-unit\">BPM</span></strong></button>"
        ),
    }
    put!(out, "</div></div>{}</div></div>", nudge("Increase", 1, bpm >= dial::MAX, "+"));
}

fn recap(out: &mut String, app: &App) {
    let Some((st, r)) = app.stage.as_ref().and_then(|s| Some((s, s.recap.as_ref()?))) else { return };
    let (run, part) = (&r.run, app.session.part);
    let colors = tint(part, app.dark);
    let delta = r.delta.map(|d| round(d) as i32).filter(|d| *d != 0);
    let phrases = st.score.as_ref().map_or(&[][..], |s| &s.phrases);
    let delta = delta.map_or(String::new(), |d| {
        format!("<span class=\"recap-delta{}\" data-testid=\"recap-summary-line\">{}{d}%</span>", when(d > 0, " recap-delta-up"), when(d > 0, "+"))
    });
    put!(
        out,
        "<div data-k=\"recap\" class=\"modal-backdrop\">{}<section class=\"sheet-panel recap-sheet-reveal\" role=\"dialog\" aria-label=\"Rehearsal Recap\" data-testid=\"recap-sheet\">\
         <div class=\"sheet-header\"><h2 class=\"sheet-title\">Tuning Summary</h2>{}</div><div class=\"recap-score-hero{}\"><div class=\"recap-hero-left\">\
         <div class=\"recap-companion-halo\" style=\"background:{};color:{};box-shadow:0 0 22px {}\">{}</div><div class=\"recap-hero-stats\"><div class=\"recap-pct-row\">\
         <div class=\"recap-pct\" data-testid=\"recap-accuracy\">{}%</div>{delta}</div></div></div>{}</div>",
        dismiss("Close recap"), close("Close recap"), when(r.celebrate, " recap-score-hero-celebrate"),
        colors.soft, colors.main, colors.glow, critter(part, 38, if r.celebrate { Mood::Radiant } else { Mood::Idle }),
        round(run.accuracy) as i32, hero_medal(run.tier, run.accuracy, colors.main)
    );
    if let Some(tip) = &run.tip {
        put!(out, "<div class=\"recap-coach-tip\" data-testid=\"recap-coach-tip\">{}</div>", Esc(tip));
    }
    let weakest = grade::weakest(&run.scores).map(|w| w.phrase);
    if !run.scores.is_empty() {
        out.push_str("<div class=\"phrase-flow\" data-testid=\"phrase-heatmap\">");
        for (i, s) in run.scores.iter().enumerate() {
            let phrase = phrases.get(s.phrase as usize);
            let named = [s.section.as_deref(), phrase.and_then(|p| p.section.as_deref())].into_iter().flatten().map(str::trim).find(|t| !t.is_empty());
            let label = named.map_or(format!("Phrase {}", s.phrase + 1), str::to_string);
            let (weak, gold) = (weakest == Some(s.phrase), run.golden.contains(&s.phrase));
            let tone = match s.accuracy {
                _ if s.voiced == 0 => "neutral",
                a if a >= 80.0 => "sage",
                a if a >= 55.0 => "amber",
                _ => "terracotta",
            };
            let (percent, told) = if s.voiced > 0 {
                let p = format!("{}%", round(s.accuracy) as i32);
                (p.clone(), p + when(gold, ", Gold phrase"))
            } else {
                ("—".into(), "no mic frames".into())
            };
            put!(
                out,
                "<button type=\"button\" class=\"phrase-flow-seg heatmap-cell-{tone}{}{}\" style=\"--i:{i};flex-grow:{}\" aria-label=\"Practice {label}: {told}\" \
                 title=\"{label} · {percent}\" data-do=\"phrase {}\"><span class=\"phrase-flow-bar\" aria-hidden=\"true\"></span><span class=\"phrase-flow-tick\">{percent}{}</span>{}</button>",
                when(gold, " heatmap-cell-gold"), when(weak, " phrase-flow-seg-weakest"),
                N(phrase.map_or(4.0, |p| (p.end - p.start).max(1.0))), s.phrase, when(gold, " ★"),
                when(weak, "<span class=\"phrase-flow-weak-dot\" aria-hidden=\"true\"></span>"), label = Esc(&label)
            );
        }
        out.push_str("</div>");
    }
    let step = &run.next;
    let practice = step.phrase.is_some();
    let again = !practice && step.song.is_none() && step.mode.is_none() && step.tempo.is_none();
    put!(
        out,
        "<div class=\"recap-actions\"><button type=\"button\" class=\"btn btn-primary recap-primary-cta\" data-testid=\"{}\" data-do=\"step\"><span>{}</span>{}</button><div class=\"recap-secondary-row\">",
        if practice { "practice-weakest-btn" } else { "recap-next-step-btn" }, Esc(&step.label), line("recap-next-sublabel", step.detail.unwrap_or(""))
    );
    if !practice {
        let phrase = weakest.or(phrases.first().map(|p| p.index)).unwrap_or(0);
        put!(out, "<button type=\"button\" class=\"btn\" data-testid=\"practice-weakest-btn\" data-do=\"phrase {phrase}\">Loop Weakest</button>");
    }
    if !again {
        out.push_str("<button data-k=\"again\" type=\"button\" class=\"btn\" data-do=\"again\">Sing Again</button>");
    }
    if step.song.is_none() && app.next_song().is_some() {
        out.push_str("<button data-k=\"next\" type=\"button\" class=\"btn\" data-do=\"next\">Next Hymn</button>");
    }
    out.push_str("</div></div></section></div>");
}

/// `2026-12-20` as `Dec 20`.
fn short_date(date: &str) -> String {
    const MONTHS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    let mut parts = date.split('-').skip(1).map(|p| p.parse::<usize>().unwrap_or(0));
    let (month, day) = (parts.next().unwrap_or(0), parts.next().unwrap_or(0));
    MONTHS.get(month.wrapping_sub(1)).map_or(String::new(), |m| format!("{m} {day}"))
}
