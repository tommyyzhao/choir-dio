//! Port of `baml_src/validation.baml`; `test/rules.node.test.ts` holds the two together.
use crate::model::*;

const TOL: f64 = 0.02;
const ONSET_TOL: f64 = 0.05;

fn near(a: f64, b: f64, tol: f64) -> bool {
    (a - b).abs() <= tol
}

fn is_multiple(value: f64, step: f64) -> bool {
    let ratio = value / step;
    step > 0.0 && near(ratio, ratio.round(), TOL / step)
}

fn error(code: &'static str, message: String) -> Issue {
    Issue { severity: Severity::Error, code, message, part: None, measure_number: None, phrase_index: None, beat: None }
}

fn warning(code: &'static str, message: String) -> Issue {
    Issue { severity: Severity::Warning, ..error(code, message) }
}

impl Issue {
    fn part(self, part: Part) -> Self {
        Self { part: Some(part), ..self }
    }
    fn measure(self, n: i64) -> Self {
        Self { measure_number: Some(n), ..self }
    }
    fn phrase(self, n: i64) -> Self {
        Self { phrase_index: Some(n), ..self }
    }
    fn beat(self, beat: f64) -> Self {
        Self { beat: Some(beat), ..self }
    }
}

/// (hard min, usual min, usual max, hard max)
fn range(part: Part) -> [i64; 4] {
    match part {
        Part::Soprano => [48, 57, 84, 96],
        Part::Alto => [43, 52, 79, 88],
        Part::Tenor => [36, 45, 72, 81],
        Part::Bass => [28, 38, 67, 76],
    }
}

fn metadata(s: &Score, out: &mut Vec<Issue>) {
    let (n, unit, bpm) = (s.beats_per_measure, s.beat_unit, s.default_bpm);
    if s.slug.trim().is_empty() {
        out.push(error("EMPTY_SLUG", "Song slug must not be empty".into()));
    }
    if s.title.trim().is_empty() {
        out.push(error("EMPTY_TITLE", "Song title must not be empty".into()));
    }
    if !(0..=11).contains(&s.key_tonic_pc) {
        out.push(error("KEY_TONIC_OUT_OF_RANGE", format!("key_tonic_pc must be 0..11, got {}", s.key_tonic_pc)));
    }
    if !(1..=12).contains(&n) {
        out.push(error("TIME_SIG_NUMERATOR_INVALID", format!("beats_per_measure must be 1..12, got {n}")));
    }
    if ![1, 2, 4, 8, 16].contains(&unit) {
        out.push(error("TIME_SIG_DENOMINATOR_INVALID", format!("beat_unit must be 1, 2, 4, 8, or 16, got {unit}")));
    }
    if !(30..=240).contains(&bpm) {
        out.push(error("BPM_OUT_OF_RANGE", format!("default_bpm must be 30..240, got {bpm}")));
    }
    // Compound meters (6/8, 9/8, 12/8) play default_bpm as dotted-quarter beats.
    if unit == 8 && n >= 6 && n % 3 == 0 && bpm > 100 {
        out.push(warning("COMPOUND_BPM_LIKELY_EIGHTHS", format!("default_bpm {bpm} in {n}/8 is dotted-quarter beats; divide by 3 if it counts eighths")));
    }
    if s.pickup_beats < -TOL || s.pickup_beats >= n as f64 - TOL {
        out.push(error("PICKUP_OUT_OF_RANGE", format!("pickup_beats ({:?}) must be in [0, {n})", s.pickup_beats)).beat(0.0));
    }
    if s.total_beats <= TOL {
        out.push(error("TOTAL_BEATS_INVALID", format!("total_beats must be positive, got {:?}", s.total_beats)));
    }
}

fn bar_starts(s: &Score, out: &mut Vec<Issue>) {
    let mut prev = s.pickup_beats;
    for (i, &start) in s.bar_starts.iter().flatten().enumerate() {
        let ok = if i == 0 { near(start, prev, TOL) } else { start > prev + TOL };
        if !ok || start >= s.total_beats - TOL {
            let bar = i as i64 + 1;
            out.push(error("BAR_STARTS_INVALID", format!("bar_starts must begin at pickup_beats, increase, and stay inside the song; bar {bar} starts at {start:?}")).measure(bar).beat(start));
        }
        prev = start;
    }
}

fn phrases(s: &Score, out: &mut Vec<Issue>) {
    let Some(last) = s.phrases.last() else {
        out.push(error("NO_PHRASES", "SongScore must define at least one phrase".into()));
        return;
    };
    let mut expected = 0.0;
    for (i, p) in s.phrases.iter().enumerate() {
        let (index, start, end) = (p.index, p.start_beat, p.end_beat);
        let mut push = |code, message| out.push(error(code, message).phrase(index).beat(start));
        if index != i as i64 {
            push("PHRASE_INDEX_DISCONTINUITY", format!("Phrase {i} has index {index}"));
        }
        if end <= start + TOL {
            push("PHRASE_EMPTY_SPAN", format!("Phrase {index} end_beat ({end:?}) must exceed start_beat ({start:?})"));
        }
        if !near(start, expected, TOL) {
            push("PHRASE_CONTINUITY_GAP", format!("Phrase {index} starts at {start:?} but expected {expected:?}"));
        }
        expected = end;
    }
    if !near(last.end_beat, s.total_beats, TOL) {
        out.push(error("PHRASE_TOTAL_MISMATCH", format!("Final phrase ends at {:?} but total_beats is {:?}", last.end_beat, s.total_beats)).phrase(last.index).beat(last.end_beat));
    }
}

fn pickup(s: &Score, voices: &Voices, out: &mut Vec<Issue>) {
    let (pickup, total, n) = (s.pickup_beats, s.total_beats, s.beats_per_measure);
    if s.bar_starts.is_some() || pickup <= TOL || n <= 0 || total <= TOL {
        return;
    }
    if !is_multiple(total - pickup, n as f64) && !is_multiple(total, n as f64) {
        out.push(error("PICKUP_ALIGNMENT", format!("total_beats ({total:?}) does not align with pickup_beats ({pickup:?}) and {n}-beat measures")).measure(0).beat(0.0));
    }
    if !PARTS.iter().any(|&p| voices.of(p).iter().any(|x| x.start_beat < pickup - TOL)) {
        out.push(error("PICKUP_EMPTY", format!("pickup_beats is {pickup:?} but no part starts in [0, {pickup:?})")).measure(0).beat(0.0));
    }
}

fn notes(s: &Score, part: Part, notes: &[Note], out: &mut Vec<Issue>) {
    let name = part.label();
    if notes.is_empty() {
        out.push(error("EMPTY_PART", format!("{name} has no notes")).part(part));
        return;
    }
    let [hard_min, min, max, hard_max] = range(part);
    let (mut prev_start, mut prev_end) = (-1.0, -1.0);
    for note in notes {
        let (start, length, midi, index) = (note.start_beat, note.duration_beat, note.midi, note.phrase_index);
        let end = start + length;
        let mut push = |issue: Issue| out.push(issue.part(part).phrase(index).beat(start));
        if length <= TOL {
            push(error("NON_POSITIVE_DURATION", format!("{name} note at beat {start:?} has non-positive duration {length:?}")));
        }
        if start < -TOL {
            push(error("NEGATIVE_START_BEAT", format!("{name} note starts before beat 0 ({start:?})")));
        }
        if end > s.total_beats + TOL {
            push(error("NOTE_EXCEEDS_TOTAL_BEATS", format!("{name} note ends at {end:?} past total_beats ({:?})", s.total_beats)));
        }
        if prev_start >= 0.0 && start < prev_start - TOL {
            push(error("UNSORTED_NOTES", format!("{name} note at {start:?} appears after {prev_start:?}")));
        } else if prev_end >= 0.0 && start < prev_end - TOL {
            push(error("OVERLAPPING_NOTES", format!("{name} note at {start:?} overlaps previous note ending at {prev_end:?}")));
        }
        // Every hard range already lies inside the playable 24..108.
        if midi < hard_min || midi > hard_max {
            push(error("VOICE_RANGE_EXTREME", format!("{name} MIDI {midi} at beat {start:?} outside playable vocal bounds [{hard_min}, {hard_max}]")));
        } else if midi < min || midi > max {
            push(warning("VOICE_RANGE_TESSITURA", format!("{name} MIDI {midi} at beat {start:?} outside standard choral range [{min}, {max}]")));
        }
        match usize::try_from(index).ok().and_then(|i| s.phrases.get(i)) {
            None => push(error("INVALID_PHRASE_INDEX", format!("{name} note at beat {start:?} references missing phrase_index {index}"))),
            Some(p) if start < p.start_beat - TOL || end > p.end_beat + TOL => {
                push(error("PHRASE_SEAM_CROSSING", format!("{name} note [{start:?}, {end:?}] crosses phrase {} bounds [{:?}, {:?}]", p.index, p.start_beat, p.end_beat)));
            }
            _ => {}
        }
        (prev_start, prev_end) = (start, end);
    }
}

fn mean_midi(notes: &[Note]) -> Option<f64> {
    let (mut sum, mut length) = (0.0, 0.0);
    for n in notes {
        sum += n.midi as f64 * n.duration_beat;
        length += n.duration_beat;
    }
    (length > TOL).then(|| sum / length)
}

fn crossings(upper: Part, lower: Part, voices: &Voices, out: &mut Vec<Issue>) {
    let (up, low) = (voices.of(upper), voices.of(lower));
    let (upper, name) = (upper.label(), lower.label());
    if let (Some(u), Some(l)) = (mean_midi(up), mean_midi(low)) {
        if l > u + 0.5 {
            out.push(error("VOICE_MEAN_INVERSION", format!("{name} mean pitch ({:?}) sits above {upper} ({:?}) — likely octave transposition error", l.round(), u.round())).part(lower));
        }
    }
    let (mut i, mut j, mut mild) = (0, 0, 0);
    while i < up.len() && j < low.len() {
        let (u, l) = (&up[i], &low[j]);
        let (u_end, l_end) = (u.start_beat + u.duration_beat, l.start_beat + l.duration_beat);
        let start = u.start_beat.max(l.start_beat);
        let gap = l.midi - u.midi;
        if u_end.min(l_end) - start > TOL && gap > 0 {
            let mut push = |code, unit| {
                out.push(warning(code, format!("{name} ({}) crosses {gap} {unit} above {upper} ({}) at beat {start:?}", l.midi, u.midi)).part(lower).phrase(l.phrase_index).beat(start));
            };
            // Printed hymns do cross this far, so a person decides; octave slips still fail VOICE_MEAN_INVERSION.
            if gap >= 5 {
                push("SEVERE_VOICE_CROSSING", "semitones");
            } else if mild < 6 {
                mild += 1;
                push("VOICE_CROSSING", "semitone(s)");
            }
        }
        if u_end <= l_end + TOL {
            i += 1;
        } else {
            j += 1;
        }
    }
}

/// (number, start, end); the pickup is measure 0.
fn build_measures(s: &Score) -> Vec<(i64, f64, f64)> {
    let mut out = vec![];
    if s.beats_per_measure <= 0 || s.total_beats <= TOL {
        return out;
    }
    let mut cursor = 0.0;
    if s.pickup_beats > TOL {
        cursor = s.pickup_beats.min(s.total_beats);
        out.push((0, 0.0, cursor));
    }
    let mut number = 1;
    let mut push = |end: f64, cursor: &mut f64| {
        out.push((number, *cursor, end));
        *cursor = end;
        number += 1;
    };
    match s.bar_starts.as_deref() {
        Some([_, rest @ ..]) => {
            for &next in rest.iter().chain([&s.total_beats]) {
                push(next, &mut cursor);
            }
        }
        _ => {
            while cursor < s.total_beats - TOL {
                push((cursor + s.beats_per_measure as f64).min(s.total_beats), &mut cursor);
            }
        }
    }
    out
}

fn part_in_measure(notes: &[Note], part: Part, (number, start, end): (i64, f64, f64), out: &mut Vec<Issue>) -> f64 {
    let (name, expected) = (part.label(), end - start);
    let mut sum = 0.0;
    for note in notes.iter().filter(|n| n.start_beat >= start - TOL && n.start_beat < end - TOL) {
        let (at, note_end) = (note.start_beat, note.start_beat + note.duration_beat);
        if note_end > end + TOL {
            out.push(error("BARLINE_CROSSING", format!("{name} note at beat {at:?} crosses measure {number} barline ({end:?}); split tied notes with articulated = false")).part(part).measure(number).phrase(note.phrase_index).beat(at));
        }
        sum += note_end.min(end) - at;
    }
    if sum > expected + TOL {
        out.push(error("MEASURE_BEAT_OVERFLOW", format!("{name} measure {number} sums to {sum:?} beats (> {expected:?})")).part(part).measure(number).beat(start));
    }
    sum
}

fn measures(s: &Score, voices: &Voices, out: &mut Vec<Issue>) -> usize {
    let all = build_measures(s);
    for &m in &all {
        let (number, start, end) = m;
        let expected = end - start;
        let sums = PARTS.map(|p| part_in_measure(voices.of(p), p, m, out));
        let someone_sings = sums.iter().any(|&x| x > TOL);
        for (part, sum) in PARTS.into_iter().zip(sums) {
            let name = part.label();
            let mut push = |issue: Issue| out.push(issue.part(part).measure(number).beat(start));
            if sum <= TOL {
                if someone_sings {
                    push(warning("MEASURE_WHOLE_REST", format!("{name} rests through measure {number}")));
                }
            } else if sum < expected - TOL {
                // Hymns do print rests in one voice, so a clean gap is only a warning: never make a rest a held note.
                push(if is_multiple(expected - sum, 0.5) {
                    warning("MEASURE_HAS_REST", format!("{name} measure {number} sums to {sum:?} of {expected:?} beats (rest detected)"))
                } else {
                    error("MEASURE_BEAT_SUM_MISMATCH", format!("{name} measure {number} sums to {sum:?} beats, expected {expected:?}"))
                });
            }
        }
    }
    all.len()
}

fn onsets(notes: &[Note]) -> impl Iterator<Item = f64> + '_ {
    notes.iter().filter(|n| n.articulated).map(|n| n.start_beat)
}

fn syllables(s: &Score, number: i64, list: &[Syllable], pool: &[f64], out: &mut Vec<Issue>) {
    let mut prev = -1.0;
    for syllable in list {
        let (at, text) = (syllable.start_beat, &syllable.text);
        let mut push = |code, message| out.push(error(code, message).beat(at));
        if text.trim().is_empty() {
            push("EMPTY_SYLLABLE_TEXT", format!("Verse {number} has an empty syllable at beat {at:?}"));
        }
        if at < -TOL || at >= s.total_beats + TOL {
            push("SYLLABLE_OUT_OF_BOUNDS", format!("Verse {number} syllable \"{text}\" beat {at:?} outside [0, {:?})", s.total_beats));
        }
        if prev >= 0.0 && at <= prev + 0.01 {
            push("SYLLABLE_ORDER_OR_DUPLICATE", format!("Verse {number} syllable \"{text}\" beat {at:?} is not strictly after {prev:?}"));
        }
        prev = at;
        if !pool.iter().any(|&b| near(b, at, ONSET_TOL)) {
            push("ORPHAN_SYLLABLE", format!("Verse {number} syllable \"{text}\" at beat {at:?} does not align with an articulated note onset"));
        }
    }
}

fn verse(s: &Score, v: &Verse, voices: &Voices, soprano: &[f64], all: &[f64], out: &mut Vec<Issue>) {
    let (number, count) = (v.verse_number, v.syllables.len());
    if count == 0 {
        out.push(error("EMPTY_VERSE_SYLLABLES", format!("Verse {number} has no syllables")));
        return;
    }
    syllables(s, number, &v.syllables, if s.is_strophic { soprano } else { all }, out);
    for own in v.own_words.iter().flatten() {
        for &part in &own.parts {
            let pool: Vec<f64> = onsets(voices.of(part)).collect();
            syllables(s, number, &own.syllables, &pool, out);
        }
        let (start, end) = (own.start_beat, own.end_beat);
        let inside = own.syllables.iter().all(|x| x.start_beat >= start && x.start_beat < end);
        if start >= end || own.parts.is_empty() || !inside {
            let message = format!("Verse {number} own words need voices, and beats from {start:?} to {end:?} around every syllable");
            out.push(error("OWN_WORDS_INVALID", message).beat(start));
        }
    }
    if s.is_strophic && count > soprano.len() {
        out.push(error("SYLLABLE_NOTE_MISMATCH", format!("Verse {number} has {count} syllables but Soprano only has {} articulated notes", soprano.len())));
    } else if s.is_strophic && count * 2 < soprano.len() {
        out.push(warning("SPARSE_SYLLABLES", format!("Verse {number} has only {count} syllables for {} articulated Soprano notes", soprano.len())));
    }
}

/// Checks one set of notes and the verses sung to it. Returns the number of measures.
fn music(s: &Score, voices: &Voices, verses: &[&Verse], out: &mut Vec<Issue>) -> usize {
    pickup(s, voices, out);
    for part in PARTS {
        notes(s, part, voices.of(part), out);
    }
    for pair in PARTS.windows(2) {
        crossings(pair[0], pair[1], voices, out);
    }
    let count = measures(s, voices, out);
    let soprano: Vec<f64> = onsets(&voices.soprano).collect();
    let all: Vec<f64> = PARTS.iter().flat_map(|&p| onsets(voices.of(p))).collect();
    for (i, v) in verses.iter().enumerate() {
        let number = v.verse_number;
        if number < 1 {
            out.push(error("INVALID_VERSE_NUMBER", format!("verse_number must be >= 1, got {number}")));
        }
        if verses[..i].iter().any(|x| x.verse_number == number) {
            out.push(error("DUPLICATE_VERSE_NUMBER", format!("Duplicate verse_number {number}")));
        }
        verse(s, v, voices, &soprano, &all, out);
    }
    count
}

pub fn validate(s: &Score) -> Report {
    let mut issues = vec![];
    metadata(s, &mut issues);
    bar_starts(s, &mut issues);
    phrases(s, &mut issues);
    let mut own: Vec<i64> = vec![];
    for m in s.verse_music.iter().flatten() {
        for &number in &m.verses {
            if own.contains(&number) || !s.verses.iter().any(|v| v.verse_number == number) {
                issues.push(error("VERSE_MUSIC_INVALID", format!("verse_music must name each verse once and only verses of the song, got {number}")));
            }
            own.push(number);
        }
        let sung: Vec<&Verse> = s.verses.iter().filter(|v| m.verses.contains(&v.verse_number)).collect();
        music(s, &m.parts, &sung, &mut issues);
    }
    let sung: Vec<&Verse> = s.verses.iter().filter(|v| !own.contains(&v.verse_number)).collect();
    let measure_count = music(s, &s.parts, &sung, &mut issues);
    let error_count = issues.iter().filter(|i| i.severity == Severity::Error).count();
    Report { is_valid: error_count == 0, error_count, warning_count: issues.len() - error_count, measure_count, issues }
}

pub fn summarize(s: Score, r2_key: Option<String>, version: i64) -> SongSummary {
    let captions = s.phrases.iter().any(|p| p.caption.as_deref().is_some_and(|c| !c.trim().is_empty()));
    SongSummary {
        has_lyrics: s.lyrics_enabled && (!s.verses.is_empty() || captions),
        verse_count: s.verses.len() as i64,
        phrase_count: s.phrases.len() as i64,
        slug: s.slug,
        title: s.title,
        tune_name: s.tune_name,
        composer: s.composer,
        key_tonic_pc: s.key_tonic_pc,
        mode: s.mode,
        default_bpm: s.default_bpm,
        is_strophic: s.is_strophic,
        r2_key,
        version,
        services: None,
    }
}
