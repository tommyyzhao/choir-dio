//! The whole app as one state: events of the browser come in, orders for it go out.
use crate::dial::{self, Dial};
use crate::engrave::{engrave, Options, Sheet};
use crate::grade::{align, grade, Run, Sample, Setting};
use crate::html::N;
use crate::json::{quote, Json};
use crate::page::page;
use crate::paint::Words;
use crate::player::{Cue, Mode, Moment, Player, Status};
use crate::roll::{self, Roll};
use crate::score::*;
use crate::session::{Session, View, VIEWS};
use crate::sheet;
use crate::small::{number, sort, Decimal};
use crate::theme::{theme, tint};
use crate::timeline::Loop;
use crate::touch::Timbre;
use crate::voice::{sung_at, CaptureClock, Frame, Reading, Voice, Zone};
use std::rc::Rc;

const TONE: &str = "choir_dio_design_style_id";
/// Songs fetched at once for the pictures on their cards.
const FETCHES: usize = 4;
/// Cards of the library that get a picture.
const PICTURES: usize = 12;
/// Between two samples of a run, in seconds.
const SAMPLE_GAP: f64 = 0.02;
const MOST_SAMPLES: usize = 20_000;

/// Leaves an order for the browser: its name and what goes with it, as JSON.
macro_rules! order {
    ($app:expr, $name:literal $(, $v:expr)*) => {{
        let out = &mut $app.orders;
        out.push_str(concat!("[\"", $name, "\""));
        $( ($v).put(out); )*
        out.push_str("],");
    }};
}

trait Put {
    fn put(&self, out: &mut String);
}
impl Put for Json {
    fn put(&self, out: &mut String) {
        out.push(',');
        self.write(out);
    }
}
impl Put for f64 {
    fn put(&self, out: &mut String) {
        Json::Num(*self).put(out);
    }
}
impl Put for i32 {
    fn put(&self, out: &mut String) {
        (*self as f64).put(out);
    }
}
impl Put for bool {
    fn put(&self, out: &mut String) {
        Json::Bool(*self).put(out);
    }
}
impl Put for str {
    fn put(&self, out: &mut String) {
        out.push(',');
        quote(self, out);
    }
}
impl Put for String {
    fn put(&self, out: &mut String) {
        self.as_str().put(out);
    }
}
impl Put for Option<f64> {
    fn put(&self, out: &mut String) {
        self.map_or(Json::Null, Json::Num).put(out);
    }
}

/// What the browser tells with every call.
#[derive(Clone, Copy, Default)]
pub struct Now {
    /// `performance.now()`.
    pub ms: f64,
    /// The audio clock in seconds, 0 before there is one.
    pub audio: f64,
    /// Seconds until sound leaves the speakers.
    pub latency: f64,
    /// The browser knows that delay.
    pub knows_latency: bool,
    /// The microphone's audio context runs.
    pub hearing: bool,
}

#[derive(Clone, Debug)]
pub struct Song {
    pub slug: String,
    pub title: String,
    pub tune: Option<String>,
    pub composer: Option<String>,
    pub bpm: Option<f64>,
    pub services: Option<String>,
    /// Goes up with every correction.
    version: i32,
}

impl Song {
    fn read(v: &Json) -> Option<Song> {
        let text = |k: &str| v.get(k).str().map(str::to_string);
        Some(Song {
            slug: text("slug")?,
            title: text("title")?,
            tune: text("tune_name"),
            composer: text("composer"),
            bpm: v.get("default_bpm").num(),
            services: text("services"),
            version: v.get("version").int().unwrap_or(0),
        })
    }

    fn matches(&self, words: &[String]) -> bool {
        let or = |t: &Option<String>| t.clone().unwrap_or_default();
        let hay = format!("{} {} {} {} {}", self.title, or(&self.tune), or(&self.composer), self.slug, or(&self.services));
        has(&hay, words)
    }
}

fn has(hay: &str, words: &[String]) -> bool {
    let hay = hay.to_ascii_lowercase();
    words.iter().all(|w| hay.contains(w.as_str()))
}

fn split(query: &str) -> Vec<String> {
    query.to_ascii_lowercase().split(' ').filter(|w| !w.is_empty()).map(str::to_string).collect()
}

/// A song of the service.
#[derive(Clone)]
pub struct Entry {
    pub slug: String,
    role: Option<String>,
    pub song: Option<Song>,
}

impl Entry {
    /// "Hymn" goes without saying.
    pub fn role(&self) -> &str {
        let role = self.role.as_deref().map_or("", str::trim);
        if role.eq_ignore_ascii_case("hymn") { "" } else { role }
    }
}

pub struct Service {
    pub slug: String,
    pub label: String,
    pub date: String,
    pub songs: Vec<Entry>,
}

impl Service {
    fn read(v: &Json) -> Option<Service> {
        let mut songs: Vec<(f64, Entry)> = (v.get("songs").arr().iter())
            .filter_map(|e| {
                let entry = Entry {
                    slug: e.get("song_slug").str()?.into(),
                    role: e.get("liturgical_role").str().map(str::to_string),
                    song: Song::read(e.get("song")),
                };
                Some((e.get("sort_order").num().unwrap_or(0.0), entry))
            })
            .collect();
        sort(&mut songs, |s| s.0);
        Some(Service {
            slug: v.get("slug").str()?.into(),
            label: v.get("label").string(),
            date: v.get("service_date").string(),
            songs: songs.into_iter().map(|e| e.1).collect(),
        })
    }
}

/// A song in the picker.
pub struct Tile {
    pub slug: String,
    pub title: String,
    pub about: String,
    pub role: String,
    pub bpm: Option<f64>,
}

#[derive(Default)]
pub struct Home {
    pub query: String,
    /// The choir's week is shown, and stays without the mouse on it.
    pub open: bool,
    pinned: bool,
}

#[derive(Clone, Copy, PartialEq, Default)]
pub enum Mic {
    #[default]
    Off,
    Asking,
    On,
    Blocked,
    Missing,
}

#[derive(Default)]
pub struct Capture {
    pub state: Mic,
    pub label: String,
    /// The chosen microphone; empty is the system's own.
    pub device: String,
    pub devices: Vec<(String, String)>,
    pub blocked_seen: bool,
    pub silent: bool,
    pub silent_seen: bool,
    /// The singer turned it off, or said no: Play no longer asks.
    refused: bool,
    /// It has a clock of its own.
    own_clock: bool,
    clock: CaptureClock,
    voice: Voice,
    bleeds: bool,
    /// When a stream that has been all zeros began.
    zeros_since: Option<f64>,
    heard: bool,
    retried: bool,
    level_at: f64,
    rms: f64,
    peak: f64,
    hz: Option<f64>,
    readings: i32,
}

/// A song's notes, none while they are on their way.
struct Kept {
    slug: String,
    version: i32,
    score: Option<Rc<Score>>,
}

pub struct Recap {
    pub run: Run,
    /// Against the best before.
    pub delta: Option<f64>,
    pub celebrate: bool,
}

pub struct Stage {
    pub slug: String,
    pub score: Option<Rc<Score>>,
    pub error: Option<String>,
    /// What is typed into the song picker while it is open.
    pub picker: Option<String>,
    pub settings: bool,
    pub recap: Option<Recap>,
    pub dial: Dial,
    pub scrub: Option<String>,
    pub toast: Option<&'static str>,
    /// The starting pitch sounds.
    pub cue: bool,
    pub first_note: String,
    pub phrase: i32,
    pub sheet: Option<Sheet>,
    /// Changes whenever the sheet does.
    pub sheet_id: String,
    sheet_width: f64,
    /// The beat of the sheet's playhead.
    pub shown_beat: f64,
    line: Option<usize>,
    status: Status,
    last: Option<Moment>,
    samples: Vec<Sample>,
    sampled_at: f64,
    /// Samples of the browser tests.
    test_samples: Vec<Sample>,
    play_next: bool,
}

pub struct App {
    /// Orders not yet with the browser, each followed by a comma.
    pub orders: String,
    pub now: Now,
    /// The page has to be drawn again.
    pub dirty: bool,
    epoch: f64,
    pub session: Session,
    pub dark: bool,
    /// The singer chose the tone; otherwise it follows the system.
    chose_tone: bool,
    pub no_webgl: bool,
    pub service: Option<Service>,
    pub songs: Vec<Song>,
    pub counts: [i32; 4],
    total: i32,
    pulse_label: String,
    /// Runs of this visit are counted before the server tells.
    counted: bool,
    pub last_part: Option<Part>,
    pub loading: bool,
    pub error: Option<String>,
    pub home: Home,
    pub stage: Option<Stage>,
    pub mic: Capture,
    pub player: Player,
    pub roll: Roll,
    pub words: Words,
    scores: Vec<Kept>,
    failed: Vec<String>,
    /// Pictures on the page now, and those of the page being written.
    shown: Vec<String>,
    drawn: Vec<String>,
    pumping: bool,
    quiet: bool,
    awake: bool,
}

fn encode(text: &str) -> String {
    let mut out = String::new();
    for b in text.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// Milliseconds since 1970 as `2026-12-23T14:05:00.000Z`.
fn iso(ms: f64) -> String {
    let secs = (ms / 1000.0).floor() as i64;
    let (days, day) = (secs.div_euclid(86_400), secs.rem_euclid(86_400));
    // Years are counted from March, so a leap day comes last.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let m = (5 * doy + 2) / 153;
    let month = if m < 10 { m + 3 } else { m - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z",
        doy - (153 * m + 2) / 5 + 1, day / 3600, day / 60 % 60, day % 60, ms.rem_euclid(1000.0) as i64
    )
}

impl App {
    /// `about` holds what the browser knows at the start: storage, system tone, an id, the time.
    pub fn new(about: &Json) -> App {
        let store = about.get("store");
        let read = |k: &str| store.get(k).str().map(str::to_string);
        let style = read(TONE).filter(|s| !s.is_empty());
        App {
            orders: String::new(),
            now: Now::default(),
            dirty: true,
            epoch: about.get("epoch").num().unwrap_or(0.0),
            session: Session::new(read, about.get("id").str().unwrap_or("")),
            dark: match style.as_deref() {
                Some(s) => matches!(s, "cathedral-glass" | "dusk-echo"),
                None => about.get("dark").bool() == Some(true),
            },
            chose_tone: style.is_some(),
            no_webgl: false,
            service: None,
            songs: vec![],
            counts: [0; 4],
            total: 0,
            pulse_label: "This Sunday".into(),
            counted: false,
            last_part: None,
            loading: true,
            error: None,
            home: Home::default(),
            stage: None,
            mic: Capture::default(),
            player: Player::default(),
            roll: Roll::new(),
            words: Words::default(),
            scores: vec![],
            failed: vec![],
            shown: vec![],
            drawn: vec![],
            pumping: false,
            quiet: false,
            awake: false,
        }
    }

    pub fn start(&mut self, path: &str) {
        self.look();
        self.refresh();
        self.route(path);
    }

    /// The page, for the host to compare with the screen.
    pub fn draw(&mut self) -> String {
        self.engrave();
        self.dirty = false;
        self.drawn.clear();
        let html = page(self);
        std::mem::swap(&mut self.shown, &mut self.drawn);
        html
    }

    /// Whether a picture must be sent, or the page already has it.
    pub fn is_new(&mut self, picture: &str) -> bool {
        self.drawn.push(picture.into());
        !self.shown.iter().any(|p| p == picture)
    }

    fn look(&mut self) {
        let (t, part) = (theme(self.dark), self.session.part);
        let mut vars = obj! {};
        for p in PARTS {
            let (name, c) = (p.name().to_ascii_lowercase(), tint(p, self.dark));
            for (end, color) in [("", c.main), ("-soft", c.soft), ("-border", c.border), ("-glow", c.glow)] {
                vars.set(&format!("--part-{name}{end}"), color);
            }
        }
        let rgb = |p: Part| Json::Arr(tint(p, self.dark).rgb.iter().map(|v| (*v as f64).into()).collect());
        let [second, third] = part.beside();
        let back: [i32; 3] = if self.dark { [16, 21, 36] } else { [251, 248, 243] };
        order!(self, "look", obj! {
            "style": if self.dark { "cathedral-glass" } else { "stained-sunlight" },
            "tone": if self.dark { "dark" } else { "light" },
            "color": t.background,
            "vars": vars,
            "glow": if self.dark { 0.96 } else { 0.84 },
            "back": Json::Arr(back.iter().map(|v| (*v as f64 / 255.0).into()).collect()),
            "parts": Json::Arr(vec![rgb(part), rgb(second), rgb(third)]),
        });
    }

    // Songs and the choir's week.

    fn refresh(&mut self) {
        self.failed.clear();
        self.error = None;
        order!(self, "get", "/api/home");
        order!(self, "get", "/api/songs");
    }

    /// An answer of the server, or the reason there is none.
    fn got(&mut self, url: &str, answer: Result<&str, &str>) {
        let json = answer.ok().and_then(Json::parse);
        if url == "/api/home" {
            self.loading = false;
            match json {
                Some(v) => {
                    self.service = Service::read(v.get("service_set"));
                    self.pulse(v.get("pulse"));
                }
                None if self.service.is_none() => {
                    self.error = Some(answer.err().unwrap_or("Could not load Sunday music.").into());
                }
                None => {}
            }
        } else if let Some(song) = url.strip_prefix("/api/songs/") {
            let (slug, version) = song.split_once("?v=").unwrap_or((song, "0"));
            match json {
                Some(v) => {
                    let score = Rc::new(Score::read(v.get("score")));
                    self.scores.retain(|s| s.slug != slug);
                    let version = version.parse().unwrap_or(0);
                    self.scores.push(Kept { slug: slug.into(), version, score: Some(score) });
                    // A saved copy may have opened first.
                    let still = self.player.at(self.now.audio).status == Status::Stopped;
                    if let Some(st) = self.stage.as_mut().filter(|s| still && s.slug == slug) {
                        st.score = None;
                        st.sheet_id.clear();
                    }
                    self.open_song();
                }
                None => {
                    self.scores.retain(|s| s.slug != slug);
                    self.failed.push(slug.into());
                    if let Some(st) = self.stage.as_mut().filter(|s| s.slug == slug && s.score.is_none()) {
                        st.error = Some(answer.err().unwrap_or("Could not load score.").into());
                    }
                }
            }
        } else {
            let Some(v) = json else { return };
            self.songs = v.get("songs").arr().iter().filter_map(Song::read).collect();
        }
        // Corrected since: read again when next needed. Without a version it was the newest.
        let mut scores = std::mem::take(&mut self.scores);
        scores.retain(|s| s.score.is_none() || s.version == 0 || s.version >= self.version(&s.slug));
        self.scores = scores;
    }

    /// The newest version either list knows, 0 if none does.
    fn version(&self, slug: &str) -> i32 {
        let listed = self.sunday().iter().filter_map(|e| e.song.as_ref()).chain(&self.songs);
        listed.filter(|s| s.slug == slug).map(|s| s.version).max().unwrap_or(0)
    }

    fn pulse(&mut self, v: &Json) {
        let mut counts = [0; 4];
        for item in v.get("by_part").arr() {
            if let Some(p) = item.get("part").str().and_then(Part::from_name) {
                counts[p as usize] = item.get("count").int().unwrap_or(0).max(0);
            }
        }
        let label = v.get("service_label").str().unwrap_or("This Sunday");
        if self.counted && label == self.pulse_label {
            for (new, old) in counts.iter_mut().zip(self.counts) {
                *new = old.max(*new);
            }
        }
        self.pulse_label = label.into();
        self.counts = counts;
        self.total = v.get("total_parts_rehearsed").int().unwrap_or(0).max(counts.iter().sum());
    }

    pub fn pulse_text(&self) -> String {
        let parts = PARTS.map(|p| format!("{} {}", p.name(), self.counts[p as usize])).join(" · ");
        let runs = if self.total == 1 { "part" } else { "parts" };
        format!("{} {runs} rehearsed for {} · {parts}", self.total, self.pulse_label)
    }

    pub fn score(&self, slug: &str) -> Option<Rc<Score>> {
        self.scores.iter().find(|s| s.slug == slug)?.score.clone()
    }

    fn sunday(&self) -> &[Entry] {
        self.service.as_ref().map_or(&[], |s| &s.songs)
    }

    /// Everything but this Sunday's songs, or what the search finds, titles first.
    pub fn found(&self) -> Vec<Song> {
        let query = self.home.query.trim();
        let words = split(query);
        let listed = |s: &&Song| !query.is_empty() || !self.sunday().iter().any(|e| e.slug == s.slug);
        let mut found: Vec<Song> = self.songs.iter().filter(listed).filter(|s| s.matches(&words)).cloned().collect();
        found.sort_by_key(|s| !has(&s.title, &words)); // stable: by title within each half
        found
    }

    /// The picker's songs: this Sunday's, and the rest.
    pub fn tiles(&self, query: &str) -> (Vec<Tile>, Vec<Tile>) {
        let words = split(query);
        let tile = |slug: &str, role: &str, song: Option<&Song>| {
            let about = song.map(|s| [s.tune.as_deref(), s.composer.as_deref()]).unwrap_or_default();
            let about: Vec<&str> = about.into_iter().flatten().filter(|t| !t.is_empty()).collect();
            let t = Tile {
                slug: slug.into(),
                title: song.map_or(slug, |s| &s.title).into(),
                about: about.join(" · "),
                role: role.into(),
                bpm: song.and_then(|s| s.bpm),
            };
            has(&format!("{} {} {} {slug}", t.title, t.about, t.role), &words).then_some(t)
        };
        let rest = self.songs.iter().filter(|s| !self.sunday().iter().any(|e| e.slug == s.slug));
        (
            self.sunday().iter().filter_map(|e| tile(&e.slug, e.role(), e.song.as_ref())).collect(),
            rest.filter_map(|s| tile(&s.slug, "", Some(s))).collect(),
        )
    }

    /// Fetches the songs whose pictures are missing, those on top first.
    fn fetch(&mut self) {
        let library = |list: Vec<String>, rest: Vec<String>| list.into_iter().chain(rest.into_iter().take(PICTURES)).collect::<Vec<_>>();
        let wanted = match &self.stage {
            None => library(
                self.sunday().iter().map(|e| e.slug.clone()).collect(),
                self.found().into_iter().map(|s| s.slug).collect(),
            ),
            Some(Stage { picker: Some(query), .. }) => {
                let (sunday, rest) = self.tiles(query);
                library(sunday.into_iter().map(|t| t.slug).collect(), rest.into_iter().map(|t| t.slug).collect())
            }
            _ => return,
        };
        let mut coming = self.scores.iter().filter(|s| s.score.is_none()).count();
        for slug in wanted {
            if coming >= FETCHES {
                break;
            }
            if !self.scores.iter().any(|s| s.slug == slug) && !self.failed.contains(&slug) {
                self.ask(&slug);
                coming += 1;
            }
        }
    }

    fn ask(&mut self, slug: &str) {
        let version = self.version(slug);
        self.scores.push(Kept { slug: slug.into(), version, score: None });
        let version = if version > 0 { format!("?v={version}") } else { String::new() };
        order!(self, "get", format!("/api/songs/{}{version}", encode(slug)));
    }

    // Moving between the pages.

    fn route(&mut self, path: &str) {
        let slug = path.strip_prefix("/song/").map(|s| s.trim_end_matches('/')).filter(|s| !s.is_empty() && !s.contains('/'));
        // The home page alone needs no sound device.
        if self.stage.is_some() {
            self.player.stop();
        }
        match slug {
            Some(slug) => self.enter(slug.to_string()),
            None => {
                self.stage = None;
                self.home = Home::default();
                self.mic_off(Mic::Off);
            }
        }
    }

    fn go(&mut self, slug: Option<&str>) {
        let path = slug.map_or("/".to_string(), |s| format!("/song/{}", encode(s)));
        order!(self, "go", path);
        self.route(&slug.map_or("/".to_string(), |s| format!("/song/{s}")));
        if slug.is_none() {
            self.refresh();
        }
    }

    fn enter(&mut self, slug: String) {
        self.stage = Some(Stage {
            slug: slug.clone(),
            score: None,
            error: None,
            picker: None,
            settings: false,
            recap: None,
            dial: Dial::default(),
            scrub: None,
            toast: None,
            cue: false,
            first_note: String::new(),
            phrase: 0,
            sheet: None,
            sheet_id: String::new(),
            sheet_width: 520.0,
            shown_beat: 0.0,
            line: None,
            status: Status::Stopped,
            last: None,
            samples: vec![],
            sampled_at: -1.0,
            test_samples: vec![],
            play_next: false,
        });
        self.roll = Roll::new();
        self.player.config.range = None;
        self.player.config.repeat = false;
        if self.mic.state == Mic::Off && !self.mic.refused {
            order!(self, "mic-allowed");
        }
        if self.scores.iter().any(|s| s.slug == slug) {
            self.open_song();
        } else {
            self.ask(&slug);
        }
    }

    /// Puts the song on stage once it is here.
    fn open_song(&mut self) {
        let Some(st) = self.stage.as_mut().filter(|s| s.score.is_none()) else { return };
        let Some(score) = self.scores.iter().find(|s| s.slug == st.slug).and_then(|s| s.score.clone()) else { return };
        st.score = Some(score.clone());
        st.error = None;
        let config = &mut self.player.config;
        config.timbre = self.session.timbre();
        config.tempo = self.session.tempo(&st.slug);
        config.count_in = self.session.count_in();
        config.part = self.session.part;
        config.mode = self.session.mode();
        self.player.open((*score).clone());
        self.roll.open((*score).clone());
        let bpm = self.bpm();
        if let Some(st) = &mut self.stage {
            st.dial = Dial::at(bpm);
        }
        self.name_note();
    }

    pub fn title(&self) -> String {
        let Some(st) = &self.stage else { return String::new() };
        let listed = || {
            let songs = self.sunday().iter().filter_map(|e| e.song.as_ref()).chain(&self.songs);
            songs.into_iter().find(|s| s.slug == st.slug).map(|s| s.title.clone())
        };
        st.score.as_ref().map(|s| s.title.clone()).or_else(listed).unwrap_or_else(|| st.slug.clone())
    }

    /// Slug and title of the song after this one in the service.
    pub fn next_song(&self) -> Option<(String, String)> {
        let slug = &self.stage.as_ref()?.slug;
        let at = self.sunday().iter().position(|e| e.slug == *slug)?;
        let next = self.sunday().get(at + 1)?;
        Some((next.slug.clone(), next.song.as_ref().map_or(&next.slug, |s| &s.title).clone()))
    }

    // The song on stage.

    pub fn usual_bpm(&self) -> i32 {
        let bpm = self.stage.as_ref().and_then(|s| s.score.as_ref()).map_or(92.0, |s| s.bpm);
        round(bpm).max(1.0) as i32
    }

    pub fn bpm(&self) -> i32 {
        let tempo = self.stage.as_ref().map_or(1.0, |s| self.session.tempo(&s.slug));
        round(musical_bpm(self.usual_bpm() as f64, tempo)) as i32
    }

    /// The Amen is only sung after the last verse, so the others end before it.
    fn end(&self) -> f64 {
        let song = &self.player.song;
        let last = song.score.verses.iter().map(|v| v.number).max().unwrap_or(1);
        let waits = song.score.strophic && song.score.verses.len() > 1 && self.player.verse() < last;
        if waits && song.amen < song.score.total - 0.1 { song.amen } else { song.score.total }
    }

    /// Phrases to jump to, by their section's name.
    pub fn sections(&self) -> Vec<(i32, String)> {
        let (song, end) = (&self.player.song.score, self.end());
        let mut out: Vec<(i32, String)> = vec![];
        for p in song.phrases.iter().filter(|p| end >= song.total || p.start < end - 1e-4) {
            let name = p.section.as_deref().map(str::trim).filter(|s| !s.is_empty());
            let label = name.map_or(format!("Phrase {}", p.index + 1), str::to_string);
            if out.last().is_none_or(|l| l.1 != label) {
                out.push((p.index, label));
            }
        }
        out
    }

    fn phrase_at(&self, beat: f64) -> i32 {
        let song = &self.player.song.score;
        song.phrase_at(beat).or(song.phrases.last().map(|p| p.index)).unwrap_or(0)
    }

    fn name_note(&mut self) {
        let beat = self.player.at(self.now.audio).beat;
        let midi = self.player.song.pitch_at(self.player.verse(), self.session.part, beat);
        if let Some(st) = &mut self.stage {
            st.first_note = midi.map_or(String::new(), crate::roll::note_name);
        }
    }

    fn engrave(&mut self) {
        let (part, dark, verse, end) = (self.session.part, self.dark, self.player.verse(), self.end());
        let both = self.session.view() == View::Both;
        let last = self.player.song.score.verses.iter().map(|v| v.number).max().unwrap_or(1);
        let range = self.player.config.range;
        let Some(st) = &mut self.stage else { return };
        if self.session.view() == View::Pitch {
            st.sheet_id.clear();
            st.sheet = None;
            return;
        }
        let Some(score) = &st.score else { return };
        let verse_only = both && st.sheet_width < 680.0;
        let width = (st.sheet_width - 12.0).max(if verse_only { 448.0 } else { 460.0 }).min(720.0);
        let looped = range.map_or(String::new(), |l| format!("{}-{}", N(l.start), N(l.end)));
        let id = format!("{}/{}/{dark}/{verse}/{verse_only}/{}/{looped}", st.slug, part.name(), N(width));
        if id != st.sheet_id {
            st.sheet = Some(engrave(score, &Options {
                thumbnail: false,
                part,
                grand: true,
                verse: Some(verse),
                verse_only,
                max_beats: (end < score.total).then_some(end),
                width,
                repeat_end: score.strophic && score.verses.len() > 1 && verse < last,
            }));
            st.sheet_id = id;
        }
    }

    /// Moves the playhead of the sheet, and the sheet to the line being sung.
    fn show_beat(&mut self, beat: f64) {
        self.engrave();
        let (part, dark, still) = (self.session.part, self.dark, self.session.view() == View::Pitch);
        let Some(st) = self.stage.as_mut() else { return };
        st.shown_beat = beat;
        let Some(s) = st.sheet.as_ref().filter(|_| !still) else { return };
        order!(self, "html", ".sheet-stage-overlay", sheet::overlay(s, part, dark, beat));
        let Some(line) = s.beat_to_position(beat).map(|p| p.system) else { return };
        let before = st.line.replace(line);
        if before != Some(line) {
            let smooth = before.is_some_and(|b| line == b + 1);
            let top = if line == 0 { 0.0 } else { s.systems[line].y / s.width };
            order!(self, "scroll", ".sheet-stage-scroll", top, smooth);
        }
    }

    // Playing.

    /// Hands the player's orders to the browser.
    fn flush(&mut self) {
        for cue in std::mem::take(&mut self.player.cues) {
            match cue {
                Cue::Wake => order!(self, "wake"),
                Cue::Silence => order!(self, "mixer", "stop"),
                Cue::Note { id, line, midi, at, len, gain } => order!(self, "mixer", "note", id, line as i32, midi, at, len, gain),
                Cue::Click { at, accent } => order!(self, "mixer", "click_at", at, accent),
                Cue::Gain { line, level } => order!(self, "mixer", "gain", line as i32, level),
                Cue::List(t) => order!(self, "list", t.name()),
                Cue::Load { id, url, midi, start, end, release } => order!(self, "load", id, url, midi, start, end, release),
                Cue::Drop(id) => order!(self, "mixer", "unload", id),
                Cue::Ended => {
                    if self.mic.state == Mic::On {
                        self.celebrate(self.stage.as_ref().map_or(-1, |s| s.phrase));
                    }
                    self.finish(false, None);
                }
            }
        }
        for (key, text) in std::mem::take(&mut self.session.writes) {
            order!(self, "store", key, text);
        }
        let status = self.player.status();
        let sounding = matches!(status, Status::Playing | Status::CountingIn);
        let pump = sounding || self.player.is_starting();
        if pump != std::mem::replace(&mut self.pumping, pump) {
            order!(self, "pump", pump);
        }
        if sounding != std::mem::replace(&mut self.awake, sounding) {
            order!(self, "awake", sounding);
        }
        if let Some(st) = &mut self.stage {
            if status != std::mem::replace(&mut st.status, status) {
                self.dirty = true;
                order!(self, "frame");
            }
        }
    }

    /// Every 25 ms while something plays or is about to.
    pub fn pump(&mut self) {
        self.player.tick(self.now.audio);
        // While only the instrument sounds, the microphone learns what the speakers add to it.
        let m = self.player.at(self.now.audio);
        let quiet = match m.status {
            Status::CountingIn => true,
            Status::Playing => self.player.target(m.beat, m.verse).midi.is_none(),
            _ => false,
        };
        if quiet != std::mem::replace(&mut self.quiet, quiet) {
            order!(self, "quiet", quiet);
        }
        self.flush();
    }

    /// Draws the stage. Returns milliseconds until the next time: 0 is the next frame of the screen,
    /// -1 not before something happens.
    pub fn frame(&mut self) -> f64 {
        if self.stage.as_ref().is_none_or(|s| s.score.is_none()) {
            return -1.0;
        }
        let m = self.player.at(self.now.audio);
        let turned = self.turn_verse(&m);
        let phrase = self.phrase_at(m.beat);
        let mic = self.mic.state == Mic::On;
        let Some(st) = &mut self.stage else { return -1.0 };
        let before = st.last.replace(m);
        if phrase != st.phrase {
            // Sung through to its end, not jumped over.
            let sung = m.status == Status::Playing
                && !turned
                && phrase > st.phrase
                && before.is_some_and(|b| m.beat >= b.beat && m.beat - b.beat < 1.5);
            let done = std::mem::replace(&mut st.phrase, phrase);
            self.dirty |= st.settings;
            if sung && mic {
                self.celebrate(done);
            }
        }
        let unseen = |s: &Stage| (m.beat - s.shown_beat).abs() >= 0.12 || (s.line.is_none() && s.sheet.is_some());
        if self.stage.as_ref().is_some_and(unseen) {
            self.show_beat(m.beat);
            if matches!(m.status, Status::Stopped | Status::Paused) {
                self.name_note();
                self.dirty = true;
            }
        }
        let playing = matches!(m.status, Status::Playing | Status::CountingIn);
        self.paint(&m, playing);
        self.flush();
        match (playing, self.roll.wants_frame()) {
            (true, _) if !self.roll.scrolls_itself() => 0.0,
            // The browser scrolls the score at full rate. The voice needs about 30 updates a second.
            (true, _) | (_, true) => 20.0,
            _ => -1.0,
        }
    }

    fn paint(&mut self, m: &Moment, playing: bool) {
        let state = roll::State {
            beat: m.beat,
            part: self.session.part,
            wide: self.session.wide(),
            verse: m.verse,
            phrase: self.phrase_at(m.beat),
            range: self.player.config.range,
            repeat: self.player.config.repeat,
            count: m.count,
            playing,
            dark: self.dark,
        };
        self.roll.render(&state, self.now.ms / 1000.0, &mut self.words);
        for o in std::mem::take(&mut self.roll.orders) {
            use roll::Order::*;
            match o {
                Size { layer, width, height, css } => order!(self, "size", layer as i32, width as i32, height as i32, css),
                StopScroll => order!(self, "still"),
                Shift(px) => order!(self, "shift", px),
                Scroll { from, to, ms, start } => order!(self, "slide", from, to, ms, start),
                MarkerShown(on) => order!(self, "shown", on),
                MarkerY(px) => order!(self, "marker", "transform", format!("translate3d(0,{}px,0)", N(px))),
                MarkerColor { color, border } => {
                    order!(self, "marker", "color", color);
                    order!(self, "marker", "borderColor", border);
                }
                MarkerOpacity(v) => order!(self, "marker", "opacity", v),
                MarkerBelow(on) => order!(self, "tag", "below", if on { "true" } else { "" }),
                Octave { side, tag } => {
                    order!(self, "tag", "octave", side);
                    if !tag.is_empty() {
                        order!(self, "octave", tag);
                    }
                }
            }
        }
    }

    /// Notices the next verse, before any voice of it is drawn. True if the song simply went on.
    fn turn_verse(&mut self, m: &Moment) -> bool {
        let Some(before) = self.stage.as_ref().and_then(|s| s.last) else { return false };
        if before.verse == m.verse {
            return false;
        }
        self.dirty = true;
        let went_on = m.verse > before.verse && m.status == Status::Playing;
        if let Some(st) = &mut self.stage {
            st.last = Some(*m);
            let phrase = st.phrase;
            if went_on {
                if self.mic.state == Mic::On {
                    self.celebrate(phrase);
                }
                self.roll.reset_golden();
                self.roll.wrap_verse();
            }
        }
        went_on
    }

    /// Turns a phrase golden that was sung well.
    fn celebrate(&mut self, phrase: i32) {
        if phrase >= 0 && !self.roll.is_golden(phrase) && self.roll.hit_ratio(phrase, self.session.part) >= 0.85 {
            self.roll.mark_golden(phrase);
        }
    }

    fn forget_run(&mut self) {
        if let Some(st) = &mut self.stage {
            st.samples.clear();
            st.test_samples.clear();
            st.sampled_at = -1.0;
        }
        self.mic.voice.reset();
        self.roll.clear();
        self.roll.reset_golden();
    }

    fn seek(&mut self, beat: f64) {
        let beat = beat.clamp(0.0, self.end());
        self.jump(beat);
    }

    fn jump(&mut self, beat: f64) {
        self.player.seek(beat, self.now.audio);
        let phrase = self.phrase_at(beat);
        if let Some(st) = &mut self.stage {
            st.phrase = phrase;
        }
        self.show_beat(beat);
        self.name_note();
        order!(self, "frame");
    }

    fn set_verse(&mut self, verse: i32) {
        self.player.set_verse(verse, self.now.audio);
        self.name_note();
    }

    fn first_verse(&self) -> i32 {
        self.player.song.score.verses.first().map_or(1, |v| v.number)
    }

    fn set_range(&mut self, range: Option<Loop>) {
        self.player.configure(self.now.audio, |c| c.range = range);
    }

    fn range_of(&self, phrase: i32) -> Option<Loop> {
        let all = &self.player.song.score.phrases;
        let p = all.iter().find(|p| p.index == phrase).or(all.first())?;
        Some(Loop { start: p.start, end: p.end, phrase: Some(p.index) })
    }

    fn restart(&mut self) {
        self.forget_run();
        let range = self.player.config.range;
        if range.is_none() {
            self.set_verse(self.first_verse());
        }
        self.seek(range.map_or(0.0, |l| l.start));
    }

    /// Sings the whole song again after the recap.
    fn sing_again(&mut self) {
        self.close();
        self.set_range(None);
        self.set_verse(self.first_verse());
        self.forget_run();
        self.show_beat(0.0);
        self.player.play(Some(0.0), self.now.audio);
    }

    /// Repeats one phrase until the singer has it.
    fn practice(&mut self, phrase: i32) {
        let Some(range) = self.range_of(phrase) else { return };
        self.close();
        self.forget_run();
        self.set_range(Some(range));
        let verse = self.player.verse();
        self.player.stop();
        self.player.set_verse(verse, self.now.audio);
        self.show_beat(range.start);
        self.player.play(Some(range.start), self.now.audio);
    }

    fn toggle_play(&mut self) {
        if self.stage.as_ref().is_none_or(|s| s.score.is_none()) {
            return;
        }
        if matches!(self.player.status(), Status::Playing | Status::CountingIn) {
            return self.player.pause(self.now.audio);
        }
        if self.player.status() == Status::Stopped {
            self.roll.reset_golden();
        }
        // The browser's question about the microphone comes before the count-in.
        if self.wants_mic() {
            if let Some(st) = &mut self.stage {
                st.play_next = true;
            }
            order!(self, "unlock");
            self.mic_on(true, None);
        } else {
            self.player.play(None, self.now.audio);
        }
    }

    fn set_tempo(&mut self, bpm: i32, turned_by_hand: bool) {
        let (before, usual) = (self.bpm(), self.usual_bpm());
        let Some(st) = &mut self.stage else { return };
        self.session.set_tempo(&st.slug, bpm as f64 / usual as f64);
        let tempo = self.session.tempo(&st.slug);
        if !turned_by_hand {
            st.dial.follow(bpm - before);
        }
        self.player.configure(self.now.audio, |c| c.tempo = tempo);
    }

    fn set_mode(&mut self, mode: Mode) {
        self.session.set_mode(mode);
        self.player.configure(self.now.audio, |c| c.mode = mode);
    }

    fn set_part(&mut self, part: Part) {
        self.session.set_part(part);
        self.look();
        self.player.configure(self.now.audio, |c| c.part = part);
        if self.stage.is_some() {
            self.forget_run();
            self.name_note();
        }
    }

    fn toast(&mut self, text: &'static str, ms: i32) {
        if let Some(st) = &mut self.stage {
            st.toast = Some(text);
            order!(self, "timer", "toast", ms);
        }
    }

    /// Grades a finished run, keeps it and shows how it went.
    fn finish(&mut self, forced: bool, given: Option<Vec<Sample>>) {
        let next = self.next_song();
        let config = self.player.config.clone();
        let part = config.part;
        let Some(st) = &mut self.stage else { return };
        let Some(score) = st.score.clone() else { return };
        // Taken, not copied: the next run starts with none of these.
        let (sung, test) = (std::mem::take(&mut st.samples), std::mem::take(&mut st.test_samples));
        st.sampled_at = -1.0;
        let samples = match given {
            Some(s) => s,
            None if !test.is_empty() => test,
            None if self.now.knows_latency => sung,
            None => align(sung, &score, part, score.units_per_min(config.tempo)),
        };
        let heard = forced || (self.mic.state == Mic::On && !samples.is_empty());
        let run = grade(&samples, &score, part, &Setting {
            mode: config.mode,
            tempo: config.tempo,
            looped: config.range.is_some(),
            next: next.as_ref().map(|(slug, title)| (slug.as_str(), title.as_str())),
        });
        let at = iso(self.epoch + self.now.ms);
        let mut report = obj! {
            "song_slug": st.slug.as_str(),
            "part": part.name(),
            "mic_enabled": heard,
            "accuracy_pct": Json::Null,
            "phrase_scores": Json::Arr(if heard { run.scores.iter().map(|s| s.json()).collect() } else { vec![] }),
            "weakest_phrase_idx": Json::Null,
            "tempo_scale": config.tempo,
            "completed_at": at.as_str(),
            "anon_client_id": self.session.id.as_str(),
        };
        if let Some(service) = &self.service {
            report.set("service_slug", service.slug.as_str());
        }
        order!(self, "post", "/api/runs", report);
        self.counted = true;
        self.last_part = Some(part);
        self.counts[part as usize] += 1;
        self.total = (self.total + 1).max(self.counts.iter().sum());
        if heard {
            let tier = self.session.tier(&st.slug, part);
            let best = self.session.record(&st.slug, part, &run, config.mode, config.tempo, &at);
            if run.voiced > 0 || forced {
                let better = run.covered && best.is_some_and(|b| run.accuracy > b);
                let celebrate = better || run.tier > tier;
                let delta = best.map(|b| round_to(run.accuracy - b, 10.0));
                st.recap = Some(Recap { run, delta, celebrate });
                if celebrate {
                    self.player.cadence(self.now.audio);
                }
            }
        }
        self.dirty = true;
    }

    fn follow_step(&mut self) {
        let Some(step) = self.stage.as_ref().and_then(|s| s.recap.as_ref()).map(|r| r.run.next.clone()) else { return };
        if let Some(slug) = step.song {
            return self.go(Some(&slug));
        }
        if let Some(tempo) = step.tempo {
            self.set_tempo(round(self.usual_bpm() as f64 * tempo) as i32, false);
        }
        if let Some(mode) = step.mode {
            self.set_mode(mode);
        }
        match step.phrase {
            Some(phrase) => self.practice(phrase),
            None => self.sing_again(),
        }
    }

    // The microphone.

    fn wants_mic(&self) -> bool {
        self.mic.state != Mic::On && !self.mic.refused
    }

    pub fn hint_visible(&self) -> bool {
        self.mic.state == Mic::On && self.mic.bleeds && !self.session.hint_dismissed
    }

    /// `by_hand`: inside a click, where the browser may ask for permission.
    fn mic_on(&mut self, by_hand: bool, device: Option<&str>) {
        if device.is_none() && self.mic.state == Mic::Asking {
            return;
        }
        if let Some(d) = device {
            self.mic.device = d.into();
        }
        self.mic.state = Mic::Asking;
        self.mic.retried = false;
        order!(self, "mic", self.mic.device.as_str(), by_hand);
    }

    fn mic_off(&mut self, state: Mic) {
        if matches!(self.mic.state, Mic::On | Mic::Asking) {
            order!(self, "mic-off");
        }
        self.mic.state = state;
        self.mic.silent = false;
        self.mic.voice.reset();
        self.roll.reset_marker();
    }

    fn mic_opened(&mut self, label: &str, own_clock: bool) {
        let retried = self.mic.retried;
        self.mic = Capture {
            state: Mic::On,
            label: label.into(),
            own_clock,
            retried,
            device: std::mem::take(&mut self.mic.device),
            devices: std::mem::take(&mut self.mic.devices),
            bleeds: self.mic.bleeds,
            ..Capture::default()
        };
        if let Some(st) = &mut self.stage {
            st.toast = None;
        }
        order!(self, "devices");
        order!(self, "quiet", self.quiet);
        self.play_after_mic();
    }

    fn mic_failed(&mut self, blocked: bool, by_hand: bool) {
        self.mic.state = match (blocked, by_hand) {
            (true, true) => Mic::Blocked,
            (true, false) => Mic::Off,
            _ => Mic::Missing,
        };
        if by_hand {
            self.mic.refused |= blocked;
            self.toast(if blocked { "Microphone permission declined in browser settings." } else { "Microphone unavailable." }, 3200);
        }
        self.play_after_mic();
    }

    fn play_after_mic(&mut self) {
        if self.stage.as_mut().is_some_and(|s| std::mem::take(&mut s.play_next)) {
            self.player.play(None, self.now.audio);
        }
    }

    fn toggle_mic(&mut self) {
        if self.mic.state != Mic::On {
            self.mic.refused = false;
            return self.mic_on(true, None);
        }
        // Still asleep since the page opened: the tap means "on".
        if !self.now.hearing {
            order!(self, "unlock");
            return;
        }
        self.mic.refused = true;
        self.mic_off(Mic::Off);
    }

    /// Browsers sometimes hand out a stream of zeros. Ask once more, then tell the singer.
    fn check_silence(&mut self, r: &Reading) {
        let silent = r.rms <= 1e-6;
        self.mic.heard |= !silent;
        let since = *self.mic.zeros_since.get_or_insert(r.at);
        if self.mic.heard {
            self.dirty |= std::mem::take(&mut self.mic.silent);
        } else if !self.mic.retried && r.at - since >= 1.5 {
            self.mic.retried = true;
            self.mic.zeros_since = None;
            order!(self, "mic", self.mic.device.as_str(), false);
        } else if self.mic.retried && r.at - since >= 2.5 && !self.mic.silent {
            self.mic.silent = true;
            self.dirty = true;
            order!(self, "devices");
        }
    }

    /// One reading of the microphone. `captured` is the present time on its own clock.
    pub fn hear(&mut self, r: Reading, captured: f64) {
        if self.mic.state != Mic::On || self.stage.is_none() {
            return;
        }
        let mic = &mut self.mic;
        mic.readings += 1;
        (mic.rms, mic.hz, mic.peak) = (r.rms, r.hz, mic.peak.max(r.rms));
        self.check_silence(&r);
        self.show_level();

        let now = self.now.audio;
        let m = self.player.at(now);
        let playing = m.status == Status::Playing;
        let mapped = if self.mic.own_clock { self.mic.clock.map(r.at, captured, now) } else { r.at };
        let sung = sung_at(mapped, self.now.latency);
        let at = if playing { self.player.at(sung) } else { m };
        // Nothing from before the start, or from a verse already over.
        let stale = playing && (sung < self.player.since() || now - mapped > 0.3 || at.status != m.status || at.verse != m.verse);
        if stale {
            return self.mic.voice.reset();
        }
        let mut target = self.player.target(at.beat, at.verse);
        if !playing {
            target.level = 0.0;
            target.sounding.clear();
        }
        let f = self.mic.voice.hear(&r, at.beat, &target);
        if playing {
            self.keep(&f, target.ms_since_onset);
            self.turn_verse(&m);
        }
        self.roll.push(&f, playing, self.now.ms / 1000.0);
        if self.mic.voice.wants_headphones && !std::mem::replace(&mut self.mic.bleeds, true) {
            self.dirty = true;
        }
        if !playing && self.roll.wants_frame() {
            order!(self, "frame");
        }
    }

    fn keep(&mut self, f: &Frame, ms_since_onset: f64) {
        let (Some(st), Some(midi), Some(phrase)) = (&mut self.stage, f.target, f.phrase) else { return };
        if (st.sampled_at >= 0.0 && f.at - st.sampled_at < SAMPLE_GAP - 1e-6) || st.samples.len() >= MOST_SAMPLES {
            return;
        }
        st.sampled_at = f.at;
        st.samples.push(Sample {
            beat: round_to(f.beat, 1000.0),
            midi,
            hz: f.hz.map(|hz| round_to(hz, 100.0)),
            confidence: round_to(f.confidence, 1000.0),
            phrase,
            ms_since_onset: if f.grace { 0.0 } else { round_to(ms_since_onset, 10.0) },
            echo: f.echo,
        });
    }

    fn show_level(&mut self) {
        if !self.stage.as_ref().is_some_and(|s| s.settings) || self.now.ms - self.mic.level_at < 100.0 {
            return;
        }
        self.mic.level_at = self.now.ms;
        let level = if self.mic.rms > 0.0015 { (self.mic.rms / 0.12).powf(0.65).min(1.0) } else { 0.0 };
        order!(self, "width", ".mic-level-meter-fill", round(level * 100.0));
    }

    // Events.

    fn close(&mut self) {
        if let Some(st) = &mut self.stage {
            st.settings = false;
            st.picker = None;
            st.recap = None;
        }
    }

    fn close_pulse(&mut self) {
        self.home.open = false;
        self.home.pinned = false;
        order!(self, "timer", "pulse", -1.0);
    }

    /// True if the browser must not do what it usually does.
    pub fn event(&mut self, e: &Json, body: &str) -> bool {
        let arg = |i: usize| e.arr().get(i).unwrap_or(&Json::Null);
        let text = |i: usize| arg(i).str().unwrap_or("");
        let num = |i: usize| arg(i).num().unwrap_or(0.0);
        let on = |i: usize| arg(i).bool() == Some(true);
        let mut handled = false;
        self.dirty = true;
        match text(0) {
            "do" => {
                let (name, rest) = text(1).split_once(' ').unwrap_or((text(1), ""));
                self.act(name, rest, on(2), on(3), (num(4), num(5)));
            }
            "in" => self.typed(text(1), text(2), on(3)),
            "key" => handled = self.key(text(1), text(2), on(3), text(4), text(5)),
            "drag" => self.dragged(text(1), text(2), num(3), num(4), on(5)),
            "wheel" => {
                let by = if num(1) > 0.0 { 1 } else { -1 };
                self.nudge(if on(2) { by * 10 } else { by });
            }
            "blur" => self.typed_bpm(true),
            "size" => match text(1) {
                "roll" => {
                    self.roll.resize(num(2), num(3), num(4));
                    order!(self, "frame");
                }
                _ => {
                    if let Some(st) = self.stage.as_mut().filter(|s| num(2) >= 180.0 && round(num(2)) != s.sheet_width) {
                        st.sheet_width = round(num(2));
                        st.line = None; // its place on the screen has changed
                    }
                }
            },
            "hover" => {
                let open = on(2);
                if open && !self.home.open {
                    order!(self, "timer", "pulse", 120);
                } else if !open && !self.home.pinned {
                    order!(self, "timer", "pulse", if self.home.open { 240 } else { -1 });
                } else {
                    order!(self, "timer", "pulse", -1.0);
                }
            }
            "press" if self.home.open && text(1) != "pulse" => self.close_pulse(),
            "timer" => self.rang(text(1)),
            "got" => self.got(text(1), Ok(body)),
            "failed" => self.got(text(1), Err(body)),
            "path" => self.route(text(1)),
            "tone" if !self.chose_tone => {
                self.dark = on(1);
                self.look();
            }
            "no-webgl" => self.no_webgl = true,
            "hidden" => self.player.pause(self.now.audio),
            "awake" => {
                self.player.awake(on(1), self.now.audio);
                if !on(1) {
                    self.toast("Sound could not start. Check your connection and try again.", 4000);
                }
            }
            "listed" => {
                let timbre = if text(1) == "organ" { Timbre::Organ } else { Timbre::Piano };
                self.player.listed(timbre, &Json::parse(body).unwrap_or(Json::Null), self.now.audio);
            }
            "loaded" => self.player.loaded(num(1) as i32, on(2), self.now.audio),
            "mic-allowed" if self.wants_mic() && self.stage.is_some() => self.mic_on(false, None),
            "mic-on" => self.mic_opened(text(1), on(2)),
            "mic-failed" => self.mic_failed(on(1), on(2)),
            "devices" => {
                let read = |d: &Json| (d.get("id").string(), d.get("label").string());
                self.mic.devices = arg(1).arr().iter().map(read).collect();
            }
            "test" => self.test(text(1), arg(2)),
            _ => {}
        }
        self.fetch();
        self.flush();
        if self.stage.is_some() {
            order!(self, "frame");
        }
        handled
    }

    fn act(&mut self, name: &str, rest: &str, by_key: bool, shift: bool, at: (f64, f64)) {
        let number = || rest.parse::<i32>().unwrap_or(0);
        let now = self.now.audio;
        let empty = self.stage.as_ref().is_some_and(|s| s.score.is_none());
        if empty && matches!(name, "loop" | "pitch" | "play" | "restart") {
            return;
        }
        match name {
            "home" => self.go(None),
            "song" => {
                if self.stage.as_ref().is_some_and(|s| s.slug == rest) {
                    self.close();
                } else {
                    self.go(Some(rest));
                }
            }
            "part" => {
                if let Some(part) = Part::from_name(rest) {
                    self.set_part(part);
                }
            }
            "tone" => {
                self.dark = !self.dark;
                self.chose_tone = true;
                order!(self, "store", TONE, if self.dark { "cathedral-glass" } else { "stained-sunlight" });
                self.look();
            }
            "pulse" => {
                order!(self, "timer", "pulse", -1.0);
                self.home.open = !self.home.open;
                self.home.pinned = self.home.open;
            }
            "view" => {
                if let Some(v) = VIEWS.into_iter().find(|v| v.name() == rest) {
                    self.session.set_view(v);
                    if let Some(st) = &mut self.stage {
                        st.line = None;
                    }
                }
            }
            "settings" => {
                if let Some(st) = &mut self.stage {
                    st.settings = true;
                    order!(self, "devices");
                }
            }
            "picker" => {
                if let Some(st) = &mut self.stage {
                    st.picker = Some(String::new());
                }
            }
            "close" => self.close(),
            "blocked-seen" => self.mic.blocked_seen = true,
            "silent-seen" => self.mic.silent_seen = true,
            "hint-seen" => self.session.dismiss_hint(),
            "verse" => self.set_verse(number()),
            "section" => {
                let Some(range) = self.range_of(number()) else { return };
                self.close();
                self.roll.clear();
                if self.player.config.range.is_some() {
                    self.set_range(Some(range));
                }
                self.seek(range.start);
            }
            "timbre" => {
                let timbre = if rest == "organ" { Timbre::Organ } else { Timbre::Piano };
                self.session.set_timbre(timbre);
                self.player.configure(now, |c| c.timbre = timbre);
            }
            "tempo-reset" => self.set_tempo(self.usual_bpm(), false),
            "nudge" => self.nudge(if shift { number() * 10 } else { number() }),
            "type-bpm" if by_key => self.type_bpm(),
            "mix" => {
                if let Some(mode) = Mode::from_name(rest) {
                    self.set_mode(mode);
                }
            }
            "loop" => {
                let range = match self.player.config.range {
                    Some(_) => None,
                    None => self.range_of(self.phrase_at(self.player.at(now).beat)),
                };
                self.set_range(range);
            }
            "mic" => self.toggle_mic(),
            "pitch" => {
                let beat = self.player.at(now).beat;
                if let Some(st) = &mut self.stage {
                    st.cue = true;
                }
                order!(self, "timer", "cue", 1100);
                self.player.starting_pitch(self.session.part, Some(beat), now);
                if self.wants_mic() {
                    self.mic_on(true, None);
                }
            }
            "restart" => self.restart(),
            "play" => self.toggle_play(),
            "sheet" => self.tap_sheet(at),
            "phrase" => self.practice(number()),
            "step" => self.follow_step(),
            "again" => self.sing_again(),
            "next" => {
                if let Some((slug, _)) = self.next_song() {
                    self.go(Some(&slug));
                }
            }
            _ => {}
        }
    }

    fn tap_sheet(&mut self, (fx, fy): (f64, f64)) {
        let Some(s) = self.stage.as_ref().and_then(|s| s.sheet.as_ref()) else { return };
        let (x, y) = (fx * s.width, fy * s.height);
        let far = |i: usize| (y - s.systems[i].y - s.systems[i].height * 0.5).abs();
        let Some(line) = (0..s.systems.len()).min_by(|a, b| far(*a).total_cmp(&far(*b))) else { return };
        if let Some((verse, beat)) = s.systems[line].lyric_at(x, y).map(|w| (w.verse, w.start)) {
            if verse != self.player.verse() {
                self.set_verse(verse);
            }
            self.seek(beat);
        } else if let Some(beat) = s.hit_test_beat(line, x) {
            self.seek(beat);
        }
    }

    fn typed(&mut self, field: &str, text: &str, on: bool) {
        match field {
            "search" => self.home.query = text.into(),
            "filter" => {
                if let Some(st) = &mut self.stage {
                    st.picker = Some(text.into());
                }
            }
            "bpm" => {
                if let Some(st) = &mut self.stage {
                    st.dial.typing = Some(text.chars().filter(char::is_ascii_digit).collect());
                }
            }
            "device" => self.mic_on(true, Some(text)),
            "count-in" => {
                self.session.set_count_in(on);
                self.player.configure(self.now.audio, |c| c.count_in = on);
            }
            "repeat" => self.player.configure(self.now.audio, |c| c.repeat = on),
            "wide" => self.session.set_wide(on),
            _ => {}
        }
    }

    fn rang(&mut self, timer: &str) {
        match timer {
            "pulse" => self.home.open = !self.home.open,
            _ => {
                if let Some(st) = &mut self.stage {
                    if timer == "toast" {
                        st.toast = None;
                    } else {
                        st.cue = false;
                    }
                }
            }
        }
    }

    // The tempo dial.

    fn nudge(&mut self, by: i32) {
        if self.stage.as_ref().is_some_and(|s| s.dial.typing.is_none()) {
            self.set_tempo((self.bpm() + by).clamp(0, dial::MAX), false);
        }
    }

    fn type_bpm(&mut self) {
        let bpm = self.bpm().to_string();
        if let Some(st) = &mut self.stage {
            st.dial.typing = Some(bpm);
            order!(self, "focus", "[data-in=bpm]");
        }
    }

    fn typed_bpm(&mut self, keep: bool) {
        let typed = self.stage.as_mut().and_then(|s| s.dial.typing.take());
        if let Some(bpm) = typed.filter(|_| keep).and_then(|t| number(&t)) {
            self.set_tempo(bpm.min(dial::MAX as f64) as i32, false);
        }
    }

    fn dragged(&mut self, what: &str, phase: &str, x: f64, y: f64, on_number: bool) {
        let (ms, bpm) = (self.now.ms, self.bpm());
        let beat = self.player.at(self.now.audio).beat;
        if what == "dial" {
            let Some(st) = &mut self.stage else { return };
            match phase {
                "down" if st.dial.typing.is_none() => st.dial.down(x, y, on_number, ms, bpm),
                "move" => {
                    if let Some(bpm) = st.dial.drag(x, y, ms) {
                        self.set_tempo(bpm, true);
                    }
                }
                _ => {
                    if st.dial.up() {
                        self.type_bpm();
                    }
                }
            }
            return;
        }
        match phase {
            "down" => self.roll.pointer_down(x, 0, beat),
            "move" => self.roll.pointer_move(x, 0),
            "up" => {
                if let Some(beat) = self.roll.pointer_up(x, 0, x) {
                    self.jump(beat);
                }
            }
            _ => self.roll.pointer_cancel(0),
        }
        let label = self.roll.scrubbing().map(|beat| self.place(beat));
        if let Some(st) = &mut self.stage {
            st.scrub = label;
        }
        order!(self, "frame");
    }

    /// Bar and beat, as a conductor counts them.
    fn place(&self, beat: f64) -> String {
        let song = &self.player.song.score;
        if beat < song.pickup {
            return format!("Pickup · Beat {}", Decimal(beat + 1.0, 1, false));
        }
        let mut bar = 0;
        while song.bar_start(bar + 1) <= beat {
            bar += 1;
        }
        format!("Bar {} · Beat {}", bar + 1, Decimal(beat - song.bar_start(bar) + 1.0, 1, false))
    }

    /// `kind` is the element with the focus: "field", "button" or neither.
    fn key(&mut self, key: &str, code: &str, shift: bool, kind: &str, area: &str) -> bool {
        if area == "bpm" {
            match key {
                "Enter" => self.typed_bpm(true),
                "Escape" => self.typed_bpm(false),
                _ => return false,
            }
            return true;
        }
        if area == "dial" && kind != "button" {
            let step = if shift { 10 } else { 1 };
            match key {
                "ArrowUp" | "ArrowRight" => self.nudge(step),
                "ArrowDown" | "ArrowLeft" => self.nudge(-step),
                "PageUp" => self.nudge(50),
                "PageDown" => self.nudge(-50),
                "Home" => self.nudge(-dial::MAX),
                "End" => self.nudge(dial::MAX),
                "Enter" | " " => self.type_bpm(),
                _ => return key == "Escape" && self.escape(),
            }
            return true;
        }
        if key == "Escape" {
            return self.escape();
        }
        let Some(st) = &self.stage else { return false };
        if kind == "field" || st.score.is_none() || st.settings || st.picker.is_some() || st.recap.is_some() {
            return false;
        }
        match (code, key) {
            // A focused button takes the space bar itself.
            ("Space", _) if kind != "button" => self.toggle_play(),
            (_, "ArrowLeft" | "ArrowRight") => {
                let step = if shift { 4.0 } else { 1.0 };
                let beat = self.player.at(self.now.audio).beat;
                self.seek(beat + if key == "ArrowLeft" { -step } else { step });
            }
            ("KeyR", _) => self.restart(),
            ("KeyL", _) => self.act("loop", "", false, false, (0.0, 0.0)),
            _ => return false,
        }
        true
    }

    fn escape(&mut self) -> bool {
        self.close();
        self.close_pulse();
        false
    }

    // For the browser tests.

    fn test(&mut self, what: &str, v: &Json) {
        match what {
            "seek" => self.jump(v.num().unwrap_or(0.0)),
            "end" => {
                self.player.pause(self.now.audio);
                let read = |s: &Json| {
                    Some(Sample {
                        beat: s.get("beat").num()?,
                        midi: s.get("midi_target").int()?,
                        hz: s.get("detected_hz").num(),
                        confidence: s.get("confidence").num()?,
                        phrase: s.get("phrase_index").int()?,
                        ms_since_onset: s.get("ms_since_note_onset").num()?,
                        echo: s.get("is_bleed_uncertain").bool()?,
                    })
                };
                let given: Vec<Sample> = v.arr().iter().filter_map(read).collect();
                self.finish(true, (!given.is_empty()).then_some(given));
            }
            "sing" => self.sing(v),
            _ => {
                let state = self.state();
                order!(self, "reply", state);
            }
        }
    }

    fn sing(&mut self, v: &Json) {
        let m = self.player.at(self.now.audio);
        let beat = v.get("beat").num().unwrap_or(m.beat);
        let midi = v.get("targetMidi").int().or(self.player.song.pitch_at(m.verse, self.session.part, beat)).unwrap_or(60);
        let off = v.get("centsDelta").num();
        let hz = v.get("detectedHz").num().or(off.map(|c| midi_to_hz(midi as f64 + c / 100.0)));
        let echo = v.get("isBleedUncertain").bool() == Some(true);
        let off = hz.map(|hz| cents(hz, midi));
        let phrase = v.get("phraseIndex").int().unwrap_or(self.phrase_at(beat));
        let confidence = v.get("confidence").num().unwrap_or(0.92);
        let f = Frame {
            at: self.now.audio,
            beat,
            hz,
            midi: hz.map(hz_to_midi),
            confidence,
            rms: 0.08,
            target: Some(midi),
            cents: off,
            zone: match off.map(f64::abs) {
                Some(o) if !echo && o <= POCKET_CENTS => Zone::Pocket,
                Some(o) if !echo && o <= DRIFT_CENTS => Zone::Drift,
                Some(_) if !echo => Zone::Off,
                _ => Zone::Uncertain,
            },
            grace: false,
            echo,
            phrase: Some(phrase),
        };
        self.roll.push(&f, true, self.now.ms / 1000.0);
        self.mic.bleeds |= echo;
        if let Some(st) = &mut self.stage {
            st.test_samples.push(Sample { beat, midi, hz, confidence, phrase, ms_since_onset: 150.0, echo });
        }
        self.show_beat(beat);
        self.paint(&Moment { beat, ..m }, false);
    }

    fn state(&self) -> Json {
        let Some(st) = &self.stage else { return Json::Null };
        let m = self.player.at(self.now.audio);
        let c = &self.player.config;
        let state = ["off", "requesting", "listening", "blocked", "unavailable"][self.mic.state as usize];
        obj! {
            "slug": st.slug.as_str(),
            "currentBeat": m.beat,
            "status": ["stopped", "counting-in", "playing", "paused"][m.status as usize],
            "myPart": c.part.name(),
            "scaffoldMode": c.mode.name(),
            "activeVerseNumber": self.player.verse(),
            "activePhraseIndex": st.phrase,
            "loop": c.range.map_or(Json::Null, |l| obj! { "startBeat": l.start, "endBeat": l.end, "phraseIndex": l.phrase }),
            "loopSong": c.repeat,
            "timbre": c.timbre.name(),
            "tempoScale": c.tempo,
            "effectiveBpm": self.bpm(),
            "countInEnabled": c.count_in,
            "zoomMode": if self.session.wide() { "full-satb" } else { "my-part" },
            "micEnabled": self.mic.state == Mic::On,
            "micState": state,
            "micDiagnostics": obj! {
                "deviceLabel": self.mic.label.as_str(),
                "workletFramesReceived": self.mic.readings,
                "maxPeak": self.mic.peak,
                "latestRms": self.mic.rms,
                "latestHz": self.mic.hz,
            },
            "viewMode": self.session.view().name(),
            "traceCount": self.roll.trace_count(),
            "recapOpen": st.recap.is_some(),
            "bleedHintVisible": self.hint_visible(),
        }
    }
}

impl Part {
    /// The two voices whose colours light the background with this one's.
    pub fn beside(self) -> [Part; 2] {
        match self {
            Part::Soprano => [Part::Tenor, Part::Alto],
            Part::Alto => [Part::Bass, Part::Soprano],
            Part::Tenor => [Part::Soprano, Part::Bass],
            Part::Bass => [Part::Alto, Part::Tenor],
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tells_the_time() {
        assert_eq!(iso(0.0), "1970-01-01T00:00:00.000Z");
        assert_eq!(iso(1_709_210_096_789.0), "2024-02-29T12:34:56.789Z");
        assert_eq!(iso(1_798_675_199_999.0), "2026-12-30T23:59:59.999Z");
    }
}
