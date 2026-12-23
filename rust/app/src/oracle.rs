//! JSON calls for the tests that hold this crate to its reference. Not in the shipped build.
use crate::grade::*;
use crate::json::Json;
use crate::player::*;
use crate::score::*;
use crate::timeline::*;
use crate::touch::Timbre;
use crate::voice::*;
use std::cell::RefCell;

#[derive(Default)]
struct World {
    player: Player,
    voice: Voice,
    buffer: Vec<u8>,
}
thread_local!(static WORLD: RefCell<World> = RefCell::new(World::default()));

fn range(v: &Json) -> Option<Loop> {
    let phrase = v.get("phraseIndex").int();
    Some(Loop { start: v.get("startBeat").num()?, end: v.get("endBeat").num()?, phrase })
}

fn cue(c: Cue) -> Option<Json> {
    Some(match c {
        Cue::Silence => Json::from(vec!["stop"]),
        Cue::Note { id, line, midi, at, len, gain } => Json::Arr(vec![
            "note".into(), id.into(), line.into(), midi.into(), at.into(), len.into(), gain.into(),
        ]),
        Cue::Click { at, accent } => Json::Arr(vec!["click".into(), at.into(), accent.into()]),
        Cue::Gain { line, level } => Json::Arr(vec!["gain".into(), line.into(), level.into()]),
        Cue::Ended => Json::from(vec!["ended"]),
        _ => return None,
    })
}

pub fn target(t: &Target) -> Json {
    obj! {
        "activeMidis": t.sounding.clone(), "accompanimentGain": t.level, "myPartMidi": t.midi,
        "phraseIndex": t.phrase, "msSinceNoteOnset": t.ms_since_onset, "msUntilNoteEnd": t.ms_until_end,
        "adjacentPartMidi": t.neighbour,
    }
}

fn read_target(v: &Json) -> Target {
    Target {
        sounding: v.get("activeMidis").arr().iter().filter_map(Json::int).collect(),
        level: v.get("accompanimentGain").num().unwrap_or(0.0),
        midi: v.get("myPartMidi").int(),
        phrase: v.get("phraseIndex").int(),
        ms_since_onset: v.get("msSinceNoteOnset").num().unwrap_or(0.0),
        ms_until_end: v.get("msUntilNoteEnd").num(),
        neighbour: v.get("adjacentPartMidi").int(),
    }
}

fn samples(v: &Json) -> Vec<Sample> {
    let read = |s: &Json| Sample {
        beat: s.get("beat").num().unwrap(),
        midi: s.get("midi_target").int().unwrap(),
        hz: s.get("detected_hz").num(),
        confidence: s.get("confidence").num().unwrap(),
        phrase: s.get("phrase_index").int().unwrap(),
        ms_since_onset: s.get("ms_since_note_onset").num().unwrap(),
        echo: s.get("is_bleed_uncertain").bool().unwrap(),
    };
    v.arr().iter().map(read).collect()
}

fn frame(f: &Frame) -> Json {
    let zone = ["uncertain", "in-pocket", "drift", "off-pitch"][f.zone as usize];
    obj! {
        "timestampSec": f.at, "beat": f.beat, "detectedHz": f.hz, "midiFloat": f.midi,
        "confidence": f.confidence, "rms": f.rms, "targetMidi": f.target, "centsDelta": f.cents,
        "zone": zone, "isOnsetGrace": f.grace, "isBleedUncertain": f.echo, "phraseIndex": f.phrase,
    }
}

impl World {
    fn answer(&mut self, call: &Json) -> Json {
        let arg = |i: usize| call.arr().get(i).unwrap_or(&crate::json::NULL);
        let num = |i: usize| arg(i).num().unwrap_or(0.0);
        if arg(0).str() == Some("all") {
            return Json::Arr(call.arr()[1..].iter().map(|c| self.answer(c)).collect());
        }
        let p = &mut self.player;
        match arg(0).str().unwrap_or("") {
            "open" => {
                p.config = Config::default();
                p.open(Score::read(arg(1)));
                let segments = p.song.segments.iter().map(|s| Json::from(vec![s.verse as f64, s.end, s.from, s.to]));
                obj! { "segments": Json::Arr(segments.collect()), "amen": p.song.amen, "total": p.song.total }
            }
            "config" => {
                let c = arg(1);
                p.configure(num(2), |to| {
                    for (k, v) in c.fields() {
                        match k.as_str() {
                            "timbre" => to.timbre = if v.str() == Some("organ") { Timbre::Organ } else { Timbre::Piano },
                            "tempoScale" => to.tempo = v.num().unwrap(),
                            "countInEnabled" => to.count_in = v.bool().unwrap(),
                            "myPart" => to.part = Part::from_name(v.str().unwrap()).unwrap(),
                            "scaffoldMode" => to.mode = Mode::from_name(v.str().unwrap()).unwrap(),
                            "loopSong" => to.repeat = v.bool().unwrap(),
                            "loop" => to.range = range(v),
                            "audibleParts" => to.audible = PARTS.map(|p| v.get(p.name()).bool().unwrap()),
                            _ => panic!("{k}"),
                        }
                    }
                });
                Json::Null
            }
            "play" => {
                p.play(arg(1).num(), num(2));
                p.awake(true, num(2));
                Json::Null
            }
            "pitch" => {
                p.starting_pitch(Part::from_name(arg(1).str().unwrap()).unwrap(), arg(2).num(), num(3));
                p.awake(true, num(3));
                Json::Null
            }
            "pause" => { p.pause(num(1)); Json::Null }
            "stop" => { p.stop(); Json::Null }
            "seek" => { p.seek(num(1), num(2)); Json::Null }
            "verse" => { p.set_verse(num(1) as i32, num(2)); Json::Null }
            "cadence" => { p.cadence(num(1)); Json::Null }
            "tick" => { p.tick(num(1)); Json::Null }
            "cues" => {
                let cues = std::mem::take(&mut p.cues);
                for c in &cues {
                    if let Cue::List(t) = c {
                        p.bank.listed(*t, &Json::Null); // no recordings here
                    }
                }
                Json::Arr(cues.into_iter().filter_map(cue).collect())
            }
            "at" => {
                let m = p.at(num(1));
                let status = ["stopped", "counting-in", "playing", "paused"][m.status as usize];
                Json::Arr(vec![status.into(), m.beat.into(), m.verse.into(), m.count.into()])
            }
            "target" => target(&p.target(num(1), num(2) as i32)),
            "mute" => {
                self.voice = Voice::default();
                Json::Null
            }
            // [hz, confidence, rms, at, echo, beat] and what should be sung.
            "hear" => {
                let r = Reading {
                    hz: arg(1).num(), confidence: num(2), rms: num(3), at: num(4), echo: arg(5).num(),
                };
                frame(&self.voice.hear(&r, num(6), &read_target(arg(7))))
            }
            // Samples, part, mode, tempo, looped, next song: for the song that is open.
            "grade" => {
                let next = arg(6).str().map(|slug| (slug, "Title"));
                let with = Setting {
                    mode: Mode::from_name(arg(3).str().unwrap()).unwrap(), tempo: num(4),
                    looped: arg(5).bool().unwrap(), next,
                };
                let r = grade(&samples(arg(1)), &p.song.score, Part::from_name(arg(2).str().unwrap()).unwrap(), &with);
                obj! {
                    "accuracyPct": r.accuracy, "coverageRatio": r.coverage, "meetsCoverage": r.covered,
                    "earnedTier": r.tier, "goldenPhraseIndices": r.golden, "longestStreakSec": r.streak,
                    "coachTip": r.tip, "scores": Json::Arr(r.scores.iter().map(PhraseScore::json).collect()),
                    "nextStep": obj! {
                        "label": r.next.label, "sublabel": r.next.detail, "phraseIndex": r.next.phrase,
                        "nextScaffold": r.next.mode.map(Mode::name), "nextTempo": r.next.tempo,
                        "nextSongSlug": r.next.song,
                    },
                }
            }
            "align" => {
                let moved = align(samples(arg(1)), &p.song.score, Part::from_name(arg(2).str().unwrap()).unwrap(), num(3));
                Json::Arr(moved.iter().map(|s| Json::from(vec![s.beat, s.midi as f64, s.phrase as f64, s.ms_since_onset])).collect())
            }
            "engrave" => crate::engrave::oracle(&p.song.score, call),
            "roll" => crate::roll::oracle(call),
            other => panic!("{other}"),
        }
    }
}

#[no_mangle]
pub extern "C" fn oracle_reserve(len: usize) -> *mut u8 {
    WORLD.with_borrow_mut(|w| {
        w.buffer = vec![0; len];
        w.buffer.as_mut_ptr()
    })
}

/// Answers the reserved call with a pointer; the length is in `oracle_length`.
#[no_mangle]
pub extern "C" fn oracle() -> *const u8 {
    WORLD.with_borrow_mut(|w| {
        let call = Json::parse(std::str::from_utf8(&w.buffer).unwrap()).unwrap();
        w.buffer = w.answer(&call).text().into_bytes();
        w.buffer.as_ptr()
    })
}

#[no_mangle]
pub extern "C" fn oracle_length() -> usize {
    WORLD.with_borrow(|w| w.buffer.len())
}
