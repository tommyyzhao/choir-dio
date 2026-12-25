//! The transport: what sounds when, and where the song is at a given moment of the audio clock.
use crate::json::Json;
use crate::score::*;
use crate::small::sort;
use crate::timeline::*;
use crate::touch::*;

const COUNT_IN: f64 = 2.0;
/// Notes are handed to the mixer this long before they sound.
const LOOKAHEAD: f64 = 0.18;
/// Lifts four part-weighted voices to a normal listening level just under the limiter.
const VOICE_GAIN: f64 = 1.25;
/// Play waits this long for recordings before it falls back to the synth.
const SAMPLE_WAIT: f64 = 1.5;

/// Mixer lines after the four voices and the instrument's own notes.
const CADENCE: usize = 5;
const CUE: usize = 6;
const ROOM: usize = 7;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Mode {
    /// Only me, Mostly me, Everyone, Others.
    Solo,
    Lead,
    Blend,
    Off,
}

pub const MODES: [Mode; 4] = [Mode::Solo, Mode::Lead, Mode::Blend, Mode::Off];

impl Mode {
    pub fn name(self) -> &'static str {
        ["solo", "lead", "blend", "off"][self as usize]
    }
    pub fn from_name(s: &str) -> Option<Mode> {
        MODES.into_iter().find(|m| m.name() == s)
    }
}

impl Timbre {
    pub fn name(self) -> &'static str {
        ["piano", "organ"][self as usize]
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Config {
    pub timbre: Timbre,
    pub tempo: f64,
    pub count_in: bool,
    pub part: Part,
    pub mode: Mode,
    pub audible: [bool; 4],
    pub range: Option<Loop>,
    pub repeat: bool,
}

impl Default for Config {
    fn default() -> Self {
        Config {
            timbre: Timbre::Piano,
            tempo: 1.0,
            count_in: true,
            part: Part::Soprano,
            mode: Mode::Lead,
            audible: [true; 4],
            range: None,
            repeat: false,
        }
    }
}

impl Config {
    pub fn gain(&self, line: usize) -> f64 {
        let instrument = line == INSTRUMENT;
        // The instrument's own notes go quiet only when every voice is off.
        if !(if instrument { self.audible.contains(&true) } else { self.audible[line] }) {
            return 0.0;
        }
        // The instrument strikes whole chords, so each of its notes is a little quieter than a voice.
        let other = if instrument { 0.45 } else { 0.65 };
        match (self.mode, line == self.part as usize) {
            (Mode::Off, true) | (Mode::Solo, false) => 0.0,
            (Mode::Solo, true) => 1.0,
            (Mode::Lead, true) => 0.85,
            (Mode::Lead, false) => 0.28,
            _ => other,
        }
    }

    /// The voice the player brings out. The singer's own part stays closest to the beat.
    fn lead(&self) -> Part {
        match (self.mode, self.part) {
            (Mode::Off, Part::Soprano) => Part::Alto,
            (Mode::Off, _) => Part::Soprano,
            (_, own) => own,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub enum Status {
    #[default]
    Stopped,
    CountingIn,
    Playing,
    Paused,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Moment {
    pub status: Status,
    pub beat: f64,
    pub verse: i32,
    /// Beats left of the count-in.
    pub count: f64,
}

/// What the singer should be singing, and what the speakers are playing, at one moment.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Target {
    pub sounding: Vec<i32>,
    pub level: f64,
    pub midi: Option<i32>,
    pub phrase: Option<i32>,
    pub ms_since_onset: f64,
    pub ms_until_end: Option<f64>,
    /// The note just before or after, close to a change.
    pub neighbour: Option<i32>,
}

/// Orders for the audio host.
#[derive(Clone, Debug, PartialEq)]
pub enum Cue {
    /// Wake the sound device, then call `awake`.
    Wake,
    Silence,
    Note { id: i32, line: usize, midi: i32, at: f64, len: f64, gain: f64 },
    Click { at: f64, accent: bool },
    Gain { line: usize, level: f64 },
    /// Fetch a list of recordings, then call `bank.listed`.
    List(Timbre),
    /// Fetch, decode and keep a recording under `id`, then call `bank.loaded`.
    Load { id: i32, url: String, midi: i32, start: f64, end: f64, release: f64 },
    Drop(i32),
    Ended,
}

#[derive(Clone, Copy, PartialEq)]
enum Held {
    No,
    Coming(i32),
    Ready(i32),
}

struct Recording {
    midi: i32,
    soft: bool,
    url: String,
    release: f64,
    span: (f64, f64),
    held: Held,
    wanted: bool,
}

#[derive(Default)]
struct Pack {
    asked: bool,
    recordings: Vec<Recording>,
}

/// The recordings the mixer holds.
#[derive(Default)]
pub struct Bank {
    packs: [Pack; 2],
    last_id: i32,
}

/// Pitch first, then hammer layer.
fn closest<'a>(
    list: impl Iterator<Item = (usize, &'a Recording)>, midi: i32, soft: bool,
) -> Option<usize> {
    list.min_by_key(|(_, r)| (r.midi - midi).abs() * 2 + (r.soft != soft) as i32).map(|r| r.0)
}

impl Bank {
    fn loading(&self, timbre: Timbre) -> bool {
        let pack = &self.packs[timbre as usize];
        let coming = |r: &Recording| r.wanted && matches!(r.held, Held::Coming(_));
        pack.asked && (pack.recordings.is_empty() || pack.recordings.iter().any(coming))
    }

    pub fn listed(&mut self, timbre: Timbre, list: &Json) {
        let read = |v: &Json| {
            let span = v.get("loop").arr();
            let edge = |i: usize| span.get(i).and_then(Json::num).unwrap_or(0.0);
            Some(Recording {
                midi: v.get("midi").int()?,
                soft: v.get("layer").str() == Some("soft"),
                url: format!("{}/{}", timbre.name(), v.get("url").str()?),
                release: v.get("releaseAt").num()?,
                span: (edge(0), edge(1)),
                held: Held::No,
                wanted: false,
            })
        };
        let pack = &mut self.packs[timbre as usize];
        pack.recordings = list.get("samples").arr().iter().filter_map(read).collect();
        pack.asked = !pack.recordings.is_empty(); // an empty list is asked for again
    }

    /// Orders what is missing, and drops every other recording once the new ones are in.
    fn want(&mut self, timbre: Timbre, needs: &[(i32, bool)], out: &mut Vec<Cue>) {
        let pack = &mut self.packs[timbre as usize];
        if pack.recordings.is_empty() {
            if !std::mem::replace(&mut pack.asked, true) {
                out.push(Cue::List(timbre));
            }
            return;
        }
        for r in self.packs.iter_mut().flat_map(|p| &mut p.recordings) {
            r.wanted = false;
        }
        let list = &mut self.packs[timbre as usize].recordings;
        for &(midi, soft) in needs {
            if let Some(i) = closest(list.iter().enumerate(), midi, soft) {
                list[i].wanted = true;
            }
        }
        for r in list.iter_mut().filter(|r| r.wanted && r.held == Held::No) {
            self.last_id += 1;
            r.held = Held::Coming(self.last_id);
            out.push(Cue::Load {
                id: self.last_id,
                url: r.url.clone(),
                midi: r.midi,
                start: r.span.0,
                end: r.span.1,
                release: r.release,
            });
        }
        self.tidy(out);
    }

    pub fn loaded(&mut self, id: i32, ok: bool, out: &mut Vec<Cue>) {
        for r in self.packs.iter_mut().flat_map(|p| &mut p.recordings) {
            if r.held == Held::Coming(id) {
                r.held = if ok { Held::Ready(id) } else { Held::No };
            }
        }
        self.tidy(out);
    }

    fn tidy(&mut self, out: &mut Vec<Cue>) {
        let mut all = self.packs.iter_mut().flat_map(|p| &mut p.recordings);
        // Old recordings stay playable until their replacements are ready.
        if all.any(|r| r.wanted && matches!(r.held, Held::Coming(_))) {
            return;
        }
        for r in self.packs.iter_mut().flat_map(|p| &mut p.recordings).filter(|r| !r.wanted) {
            if let Held::Ready(id) = r.held {
                out.push(Cue::Drop(id));
                r.held = Held::No;
            }
        }
    }

    /// The mixer's id for a pitch, or one of its own stand-in tones (-1 piano, -2 organ).
    fn pick(&self, timbre: Timbre, midi: i32, soft: bool) -> i32 {
        let list = &self.packs[timbre as usize].recordings;
        let ready = list.iter().enumerate().filter(|(_, r)| matches!(r.held, Held::Ready(_)));
        match closest(ready, midi, soft).map(|i| &list[i]) {
            // Past a minor third a shifted recording sounds worse than the synth, except outside the pack.
            Some(Recording { midi: m, held: Held::Ready(id), .. })
                if (m - midi).abs() <= 3 || !(33..=87).contains(&midi) => *id,
            _ => -1 - timbre as i32,
        }
    }
}

#[derive(Clone, Copy)]
enum Wish {
    Play(Option<f64>),
    Pitch(Part, Option<f64>),
}

#[derive(Default)]
pub struct Player {
    pub config: Config,
    pub song: Timeline,
    pub bank: Bank,
    pub cues: Vec<Cue>,
    status: Status,
    /// Where it rests while not playing, and the verse being sung.
    beat: f64,
    verse: i32,
    count: f64,
    /// Audio time, beat and verse the count-in or the playing started from.
    since: f64,
    from: f64,
    from_performed: f64,
    from_verse: i32,
    /// Beats after `since` that are already with the mixer.
    handed: f64,
    /// A start in the middle of notes sounds them too.
    held: bool,
    wish: Option<(Wish, bool, f64)>,
}

impl Player {
    pub fn open(&mut self, score: Score) {
        self.stop();
        self.song = Timeline::new(score);
        self.config.range = self.song.clip_loop(self.config.range);
        self.verse = self.song.segments[0].verse;
        self.load();
        self.levels();
    }

    pub fn status(&self) -> Status {
        self.status
    }
    pub fn verse(&self) -> i32 {
        self.verse
    }
    /// A tap on Play that still waits for the sound device or the recordings.
    pub fn is_starting(&self) -> bool {
        self.wish.is_some()
    }
    /// The first moment that belongs to the present start; earlier sound belongs to the last one.
    pub fn since(&self) -> f64 {
        self.since
    }

    fn beats_per_sec(&self) -> f64 {
        self.song.score.musical_bpm(self.config.tempo) / 60.0
    }
    fn units_per_sec(&self) -> f64 {
        self.beats_per_sec() * self.song.score.units_per_beat()
    }

    fn load(&mut self) {
        let lead = self.config.lead();
        let mut needs = vec![];
        for (line, e) in self.song.music.iter().flat_map(|m| m.iter().enumerate()).flat_map(|(l, es)| es.iter().map(move |e| (l, e))) {
            let need = (e.note.midi, plays_soft(&self.song.score, line, e.note.midi, e.note.start, lead));
            if e.strikes && !needs.contains(&need) {
                needs.push(need);
            }
        }
        self.bank.want(self.config.timbre, &needs, &mut self.cues);
    }

    fn levels(&mut self) {
        for line in 0..LINES {
            self.cues.push(Cue::Gain { line, level: VOICE_GAIN * self.config.gain(line) });
        }
        // The piano was miked at the strings and needs a room. The organ recordings carry their church.
        let level = if self.config.timbre == Timbre::Piano { 0.16 } else { 0.0 };
        self.cues.push(Cue::Gain { line: ROOM, level });
    }

    /// The host answers `Cue::List`.
    pub fn listed(&mut self, timbre: Timbre, list: &Json, now: f64) {
        self.bank.listed(timbre, list);
        if timbre == self.config.timbre && self.bank.packs[timbre as usize].asked {
            self.load();
        }
        self.settle(now);
    }

    /// The host answers `Cue::Load`.
    pub fn loaded(&mut self, id: i32, ok: bool, now: f64) {
        self.bank.loaded(id, ok, &mut self.cues);
        self.settle(now);
    }

    /// Changes settings while playing without moving the present beat.
    pub fn configure(&mut self, now: f64, change: impl FnOnce(&mut Config)) {
        let mut config = self.config.clone();
        change(&mut config);
        self.adopt(config, now);
    }
    fn adopt(&mut self, config: Config, now: f64) {
        let before = self.at(now);
        let old = std::mem::replace(&mut self.config, config);
        self.config.tempo = clamp_tempo(self.config.tempo);
        self.config.range = self.song.clip_loop(self.config.range);
        let new = &self.config;
        if *new == old {
            return;
        }
        let tempo = new.tempo != old.tempo;
        let path = new.range != old.range || new.repeat != old.repeat;
        let sound = new.timbre != old.timbre || new.part != old.part || new.mode != old.mode || new.audible != old.audible;
        self.levels();
        if sound {
            self.load();
        }
        if !(tempo || path) {
            return;
        }
        if self.status == Status::CountingIn {
            self.count_in(now, before.count, self.from, self.from_verse);
        } else if self.status == Status::Playing {
            let beat = match self.config.range {
                Some(l) if before.beat >= l.end => l.start,
                _ => before.beat,
            };
            let jumped = (beat - before.beat).abs() > 0.05;
            // Notes already with the mixer keep their place unless the beat or the speed moved.
            let handed = self.handed - (now - self.since) * self.units_per_sec();
            self.start(now, beat, before.verse, jumped);
            if tempo || jumped {
                self.cues.push(Cue::Silence);
            } else {
                self.handed = handed.max(0.0);
            }
            self.tick(now);
        }
    }

    pub fn play(&mut self, from: Option<f64>, now: f64) {
        self.ask(Wish::Play(from), now);
    }
    pub fn starting_pitch(&mut self, part: Part, beat: Option<f64>, now: f64) {
        self.ask(Wish::Pitch(part, beat), now);
    }
    fn ask(&mut self, wish: Wish, now: f64) {
        self.wish = Some((wish, false, now + SAMPLE_WAIT));
        self.cues.push(Cue::Wake);
    }

    /// The host answers `Cue::Wake`.
    pub fn awake(&mut self, ok: bool, now: f64) {
        match &mut self.wish {
            Some(w) if ok => {
                w.1 = true;
                w.2 = now + SAMPLE_WAIT;
            }
            _ => self.wish = None,
        }
        self.settle(now);
    }

    fn settle(&mut self, now: f64) {
        let Some((wish, true, until)) = self.wish else { return };
        if self.bank.loading(self.config.timbre) && now < until {
            return;
        }
        self.wish = None;
        match wish {
            Wish::Play(from) => self.begin(from, now),
            Wish::Pitch(part, beat) => {
                let beat = beat.unwrap_or(0.0);
                if let Some(midi) = self.song.pitch_at(self.verse, part, beat) {
                    self.sound(CUE, midi, false, now + 0.01, 1.15, 0.92);
                }
            }
        }
    }

    fn begin(&mut self, from: Option<f64>, now: f64) {
        let range = self.config.range;
        let total = self.song.score.total;
        if from.is_none() && self.status == Status::Paused && self.beat < total {
            if self.count > 0.0 {
                return self.count_in(now, self.count, self.from, self.from_verse);
            }
            let beat = match range {
                Some(l) if self.beat < l.start || self.beat >= l.end => l.start,
                _ => self.beat,
            };
            self.cues.push(Cue::Silence);
            self.start(now, beat, self.verse, true);
            return self.tick(now);
        }
        let seg = self.song.segment(self.verse);
        let mut beat = from.map(|b| b.clamp(0.0, total)).or(range.map(|l| l.start)).unwrap_or(self.beat);
        match range {
            Some(l) if beat >= l.end => beat = l.start,
            None if beat >= seg.end => beat = 0.0,
            _ => {}
        }
        if self.config.count_in {
            return self.count_in(now, COUNT_IN, beat, seg.verse);
        }
        self.cues.push(Cue::Silence);
        self.start(now, beat, seg.verse, beat > 0.0);
        self.tick(now);
    }

    fn count_in(&mut self, now: f64, left: f64, beat: f64, verse: i32) {
        self.cues.push(Cue::Silence);
        self.status = Status::CountingIn;
        (self.since, self.count, self.from, self.from_verse) = (now, left, beat, verse);
        let per_sec = self.beats_per_sec();
        if per_sec <= 0.0 {
            return;
        }
        for step in 0..COUNT_IN as i32 {
            let wait = step as f64 - (COUNT_IN - left);
            if wait < -0.05 {
                continue;
            }
            let at = now + wait.max(0.0) / per_sec;
            let click = beat - (COUNT_IN - step as f64) * self.song.score.units_per_beat();
            self.cues.push(Cue::Click { at, accent: is_downbeat(&self.song.score, click) });
            if step == 0 {
                let first = self.song.pitch_at(verse, self.config.part, beat);
                let tonic = tonic_near(self.song.score.key, first);
                let len = (1.8 / per_sec).min(1.4);
                self.sound(CUE, tonic, true, at, len, 0.28);
                if let Some(first) = first.filter(|m| *m != tonic) {
                    self.sound(CUE, first, true, at, len, 0.24);
                }
            }
        }
    }

    fn start(&mut self, now: f64, beat: f64, verse: i32, held: bool) {
        self.status = Status::Playing;
        self.count = 0.0;
        self.verse = verse;
        self.since = now;
        self.from = beat;
        self.from_performed = self.song.performed(verse, beat);
        self.handed = 0.0;
        self.held = held;
    }

    pub fn pause(&mut self, now: f64) {
        self.wish = None;
        if !matches!(self.status, Status::Playing | Status::CountingIn) {
            return;
        }
        let m = self.at(now);
        self.cues.push(Cue::Silence);
        (self.beat, self.verse, self.count) = (m.beat, m.verse, m.count);
        self.status = Status::Paused;
    }

    fn rest(&mut self) {
        self.status = Status::Stopped;
        (self.beat, self.count) = (0.0, 0.0);
        self.verse = self.song.segments.first().map_or(1, |s| s.verse);
    }

    pub fn stop(&mut self) {
        self.wish = None;
        self.cues.push(Cue::Silence);
        self.rest();
    }

    pub fn seek(&mut self, beat: f64, now: f64) {
        let total = self.song.score.total;
        let beat = beat.clamp(0.0, total);
        // Only the last verse sings the Amen.
        if self.config.range.is_none() && self.song.amen < total && beat >= self.song.amen {
            self.verse = self.song.segments[self.song.segments.len() - 1].verse;
        }
        (self.beat, self.count) = (beat, 0.0);
        if matches!(self.status, Status::Playing | Status::CountingIn) {
            self.cues.push(Cue::Silence);
            self.start(now, beat, self.verse, true);
            self.tick(now);
        }
    }

    pub fn set_verse(&mut self, verse: i32, now: f64) {
        let seg = self.song.segment(verse);
        let beat = self.at(now).beat;
        self.verse = seg.verse;
        if self.status == Status::Playing && self.config.range.is_none() {
            let beat = beat.min((seg.end - 0.05).max(0.0));
            self.cues.push(Cue::Silence);
            self.start(now, beat, seg.verse, beat > 0.0);
            return self.tick(now);
        }
        if self.status == Status::CountingIn {
            self.from_verse = seg.verse;
        }
        if self.beat >= seg.end {
            self.beat = 0.0;
        }
    }

    /// A soft plagal "Amen" on the current instrument, after a good run.
    pub fn cadence(&mut self, now: f64) {
        if !self.config.audible.contains(&true) {
            return;
        }
        // Tonic in E3 to Eb4, so the bass stays above E2 and the soprano below C5.
        let tonic = 52 + (self.song.score.key - 4).rem_euclid(12);
        let sixth = if self.song.score.is_minor() { 8 } else { 9 };
        let chords = [(&[-7, 0, sixth][..], 0.02, 0.48, 0.02), (&[-12, 0, 4, 7], 0.5, 0.72, 0.015)];
        for (chord, start, len, rise) in chords {
            for (i, up) in chord.iter().enumerate() {
                let roll = i as f64 * 0.035;
                let gain = if i + 1 == chord.len() { 0.35 } else { 0.3 + i as f64 * rise };
                self.sound(CADENCE, tonic + up, true, now + start + roll, len - roll, gain);
            }
        }
    }

    fn sound(&mut self, line: usize, midi: i32, soft: bool, at: f64, len: f64, gain: f64) {
        let id = self.bank.pick(self.config.timbre, midi, soft);
        self.cues.push(Cue::Note { id, line, midi, at, len, gain });
    }

    /// Hands the mixer what sounds next. Called every 25 ms while playing or waiting to.
    pub fn tick(&mut self, now: f64) {
        self.settle(now);
        let per_sec = self.beats_per_sec();
        if per_sec <= 0.0 {
            return;
        }
        if self.status == Status::CountingIn {
            let end = self.since + self.count / per_sec;
            if now + LOOKAHEAD < end {
                return;
            }
            self.start(end, self.from, self.from_verse, self.from > 0.0);
        }
        if self.status != Status::Playing {
            return;
        }
        let units = self.units_per_sec();
        let elapsed = ((now - self.since) * units).max(0.0);
        let horizon = elapsed + LOOKAHEAD * units;
        let range = self.config.range;
        let repeat = self.config.repeat;
        if range.is_none() && !repeat && elapsed >= (self.song.total - self.from_performed).max(0.0) {
            // The last chord's releases are still ringing and stop by themselves.
            self.rest();
            self.cues.push(Cue::Ended);
            return;
        }
        if horizon > self.handed {
            let slices = match range {
                Some(l) => self.song.loop_slices(self.verse, self.from, self.handed, horizon, l, self.held),
                None => self.song.song_slices(self.from_performed, self.handed, horizon, repeat, self.held),
            };
            self.held = false;
            for s in self.once(&slices) {
                let end = s.beat + s.len;
                let next = (self.song.music[s.music][s.line].iter())
                    .find(|e| e.strikes && (e.note.start - end).abs() <= BEAT_TOLERANCE)
                    .map(|e| e.note.midi);
                let lead = self.config.lead();
                let written = Written {
                    line: s.line,
                    midi: s.midi,
                    beat: s.beat,
                    len: s.len,
                    performed: self.from_performed + s.at,
                    next,
                    sec_per_beat: 1.0 / units,
                };
                let t = touch(&self.song.score, self.config.timbre, lead, &written);
                let at = now.max(self.since + s.at / units + t.onset);
                self.sound(s.line, s.midi, t.soft, at, s.len / units - t.gap, t.gain);
            }
            self.handed = horizon;
        }
        self.verse = self.at(now).verse;
    }

    /// An instrument has one key per pitch, so voices in unison strike it once, at the loudest voice's level.
    /// ponytail: after a change of part or mode, a shared note already sounding keeps its old level.
    fn once(&self, slices: &[Slice]) -> Vec<Slice> {
        let own = self.config.part as usize;
        let rank = |s: &Slice| {
            self.config.gain(s.line) * 100.0 + if s.line == own { 10.0 } else { 0.0 } - s.line as f64
        };
        let covers = |o: &Slice, s: &Slice| {
            o.midi == s.midi
                && (o.at - s.at).abs() <= BEAT_TOLERANCE
                && o.len >= s.len - BEAT_TOLERANCE
                && rank(o) > rank(s)
        };
        slices.iter().filter(|s| !slices.iter().any(|o| covers(o, s))).copied().collect()
    }

    /// Where the song is at a moment of the audio clock, now or a little earlier.
    pub fn at(&self, now: f64) -> Moment {
        let mut m = Moment { status: self.status, beat: self.beat, verse: self.verse, count: self.count };
        let mut elapsed = now - self.since;
        match self.status {
            Status::CountingIn => {
                let per_sec = self.beats_per_sec();
                let left = self.count - elapsed.max(0.0) * per_sec;
                m.verse = self.from_verse;
                if left > 0.0 {
                    m.beat = self.from - left * self.song.score.units_per_beat();
                    m.count = left;
                    return m;
                }
                elapsed = -left / per_sec;
            }
            Status::Playing => {}
            Status::Stopped => {
                m.count = 0.0;
                return m;
            }
            Status::Paused => return m,
        }
        m.status = Status::Playing;
        m.count = 0.0;
        let beats = elapsed.max(0.0) * self.units_per_sec();
        if self.config.range.is_some() {
            m.beat = beat_after(self.from, beats, self.song.score.total, self.config.range);
        } else {
            let from = if self.status == Status::Playing {
                self.from_performed
            } else {
                self.song.performed(self.from_verse, self.from)
            };
            (m.beat, m.verse) = self.song.locate(from + beats, self.config.repeat);
        }
        m
    }

    pub fn target(&self, beat: f64, verse: i32) -> Target {
        let mut t = Target::default();
        let score = &self.song.score;
        if self.song.music.is_empty() || beat < 0.0 || beat >= score.total {
            return t;
        }
        let ms_per_beat = 60_000.0 / score.units_per_min(self.config.tempo);
        let start = self.config.range.map_or(0.0, |l| l.start);
        let music = &self.song.music[self.song.music_of(verse)];
        let inside = |e: &Event| beat >= e.note.start - 1e-6 && beat < e.note.end() - 1e-6;
        for (line, events) in music.iter().enumerate() {
            let gain = self.config.gain(line);
            let own = line == self.config.part as usize;
            if gain > 0.0 {
                for e in events.iter().take_while(|e| e.note.start <= beat + 1e-6).filter(|e| inside(e)) {
                    if !t.sounding.contains(&e.note.midi) {
                        t.sounding.push(e.note.midi);
                    }
                    t.level = t.level.max(gain);
                }
            }
            if !own {
                continue;
            }
            let Some(i) = events.iter().position(|e| inside(e) || e.note.start > beat + 1e-6) else { continue };
            let e = &events[i];
            if !inside(e) {
                // A singer may come in up to 90 ms before a note that follows a rest.
                if (e.note.start - beat) * ms_per_beat <= 90.0 {
                    t.midi = Some(e.note.midi);
                    t.ms_until_end = Some((e.release - beat) * ms_per_beat);
                }
                continue;
            }
            t.midi = Some(e.note.midi);
            if !ms_per_beat.is_finite() {
                continue;
            }
            let onset = if beat >= start { e.onset.max(start) } else { e.onset };
            t.ms_since_onset = ((beat - onset) * ms_per_beat).max(0.0);
            let left = ((e.release - beat) * ms_per_beat).max(0.0);
            t.ms_until_end = Some(left);
            let beside = |o: Option<&Event>, gap: f64| {
                o.filter(|o| gap <= 0.5 && o.note.midi != e.note.midi).map(|o| o.note.midi)
            };
            if t.ms_since_onset <= 110.0 && i > 0 {
                let prev = &events[i - 1];
                t.neighbour = beside(Some(prev), e.note.start - prev.note.end());
            } else if left <= 110.0 {
                let next = events.get(i + 1);
                t.neighbour = beside(next, next.map_or(0.0, |n| n.note.start - e.note.end()));
            }
        }
        sort(&mut t.sounding, |m| *m as f64);
        t.phrase = score.phrase_at(beat);
        t
    }
}
