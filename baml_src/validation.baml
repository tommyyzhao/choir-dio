const BEAT_TOL = 0.02;
const ONSET_MATCH_TOL = 0.05;
const MIN_BPM = 30;
const MAX_BPM = 240;
const MIN_MIDI = 24;
const MAX_MIDI = 108;
const SEVERE_CROSSING_SEMITONES = 5;

const ALL_PARTS: PartName[] = [
    PartName.Soprano,
    PartName.Alto,
    PartName.Tenor,
    PartName.Bass,
];

function part_label(part: PartName) -> string {
    match (part) {
        PartName.Soprano => "Soprano",
        PartName.Alto => "Alto",
        PartName.Tenor => "Tenor",
        PartName.Bass => "Bass",
    }
}

function part_short_label(part: PartName) -> string {
    match (part) {
        PartName.Soprano => "S",
        PartName.Alto => "A",
        PartName.Tenor => "T",
        PartName.Bass => "B",
    }
}

function notes_for_part(parts: VoiceParts, part: PartName) -> NoteEvent[] {
    match (part) {
        PartName.Soprano => parts.Soprano,
        PartName.Alto => parts.Alto,
        PartName.Tenor => parts.Tenor,
        PartName.Bass => parts.Bass,
    }
}

function approx_eq(a: float, b: float, tol: float = BEAT_TOL) -> bool {
    (a - b).abs() <= tol
}

function is_multiple_of(value: float, step: float, tol: float = BEAT_TOL) -> bool {
    if (step <= 0.0) {
        return false;
    }
    let ratio = value / step;
    approx_eq(ratio, ratio.round(), tol = tol / step)
}

function voice_range_bounds(part: PartName) -> (int, int, int, int) {
    // (hard_min, soft_min, soft_max, hard_max) MIDI pitches
    match (part) {
        PartName.Soprano => (48, 57, 84, 96),
        PartName.Alto => (43, 52, 79, 88),
        PartName.Tenor => (36, 45, 72, 81),
        PartName.Bass => (28, 38, 67, 76),
    }
}

function push_issue(
    issues: ValidationIssue[],
    severity: ValidationSeverity,
    code: string,
    message: string,
    part: PartName? = null,
    measure_number: int? = null,
    phrase_index: int? = null,
    beat: float? = null,
) -> void {
    issues.push(ValidationIssue {
        severity: severity,
        code: code,
        part: part,
        measure_number: measure_number,
        phrase_index: phrase_index,
        beat: beat,
        message: message,
    });
}

function check_metadata_bounds(score: SongScore, issues: ValidationIssue[]) -> void {
    if (!score.slug.trim()) {
        push_issue(
            issues,
            ValidationSeverity.Error,
            "EMPTY_SLUG",
            "Song slug must not be empty",
        );
    }
    if (!score.title.trim()) {
        push_issue(
            issues,
            ValidationSeverity.Error,
            "EMPTY_TITLE",
            "Song title must not be empty",
        );
    }
    if (score.key_tonic_pc < 0 || score.key_tonic_pc > 11) {
        push_issue(
            issues,
            ValidationSeverity.Error,
            "KEY_TONIC_OUT_OF_RANGE",
            `key_tonic_pc must be 0..11, got ${score.key_tonic_pc}`,
        );
    }
    if (score.beats_per_measure < 1 || score.beats_per_measure > 12) {
        push_issue(
            issues,
            ValidationSeverity.Error,
            "TIME_SIG_NUMERATOR_INVALID",
            `beats_per_measure must be 1..12, got ${score.beats_per_measure}`,
        );
    }
    if (!(score.beat_unit is 1 | 2 | 4 | 8 | 16)) {
        push_issue(
            issues,
            ValidationSeverity.Error,
            "TIME_SIG_DENOMINATOR_INVALID",
            `beat_unit must be 1, 2, 4, 8, or 16, got ${score.beat_unit}`,
        );
    }
    if (score.default_bpm < MIN_BPM || score.default_bpm > MAX_BPM) {
        push_issue(
            issues,
            ValidationSeverity.Error,
            "BPM_OUT_OF_RANGE",
            `default_bpm must be ${MIN_BPM}..${MAX_BPM}, got ${score.default_bpm}`,
        );
    }
    // Compound meters (6/8, 9/8, 12/8) play default_bpm as dotted-quarter beats.
    if (
        score.beat_unit == 8 && score.beats_per_measure >= 6 && score.beats_per_measure % 3 == 0
            && score.default_bpm > 100
    ) {
        push_issue(
            issues,
            ValidationSeverity.Warning,
            "COMPOUND_BPM_LIKELY_EIGHTHS",
            `default_bpm ${score.default_bpm} in ${score.beats_per_measure}/8 is dotted-quarter beats; divide by 3 if it counts eighths`,
        );
    }
    if (
        score.pickup_beats < -BEAT_TOL
            || score.pickup_beats >= score.beats_per_measure * 1.0 - BEAT_TOL
    ) {
        push_issue(
            issues,
            ValidationSeverity.Error,
            "PICKUP_OUT_OF_RANGE",
            `pickup_beats (${score.pickup_beats}) must be in [0, ${score.beats_per_measure})`,
            beat = 0.0,
        );
    }
    if (score.total_beats <= BEAT_TOL) {
        push_issue(
            issues,
            ValidationSeverity.Error,
            "TOTAL_BEATS_INVALID",
            `total_beats must be positive, got ${score.total_beats}`,
        );
    }
}

function check_bar_starts(score: SongScore, issues: ValidationIssue[]) -> void {
    let prev = score.pickup_beats;
    let i = 0;
    for (let start in score.bar_starts ?? []) {
        let ok = if (i == 0) { approx_eq(start, prev) } else { start > prev + BEAT_TOL };
        if (!ok || start >= score.total_beats - BEAT_TOL) {
            push_issue(
                issues,
                ValidationSeverity.Error,
                "BAR_STARTS_INVALID",
                `bar_starts must begin at pickup_beats, increase, and stay inside the song; bar ${i + 1} starts at ${start}`,
                measure_number = i + 1,
                beat = start,
            );
        }
        prev = start;
        i += 1;
    }
}

function check_phrases(score: SongScore, issues: ValidationIssue[]) -> void {
    if (score.phrases.length() == 0) {
        push_issue(
            issues,
            ValidationSeverity.Error,
            "NO_PHRASES",
            "SongScore must define at least one phrase",
        );
        return;
    }
    let expected_start = 0.0;
    let i = 0;
    for (let phrase in score.phrases) {
        if (phrase.index != i) {
            push_issue(
                issues,
                ValidationSeverity.Error,
                "PHRASE_INDEX_DISCONTINUITY",
                `Phrase ${i} has index ${phrase.index}`,
                phrase_index = phrase.index,
                beat = phrase.start_beat,
            );
        }
        if (phrase.end_beat <= phrase.start_beat + BEAT_TOL) {
            push_issue(
                issues,
                ValidationSeverity.Error,
                "PHRASE_EMPTY_SPAN",
                `Phrase ${phrase.index} end_beat (${phrase.end_beat}) must exceed start_beat (${phrase.start_beat})`,
                phrase_index = phrase.index,
                beat = phrase.start_beat,
            );
        }
        if (!approx_eq(phrase.start_beat, expected_start)) {
            push_issue(
                issues,
                ValidationSeverity.Error,
                "PHRASE_CONTINUITY_GAP",
                `Phrase ${phrase.index} starts at ${phrase.start_beat} but expected ${expected_start}`,
                phrase_index = phrase.index,
                beat = phrase.start_beat,
            );
        }
        expected_start = phrase.end_beat;
        i += 1;
    }
    let last = score.phrases.at(-1);
    if (last != null && !approx_eq(last.end_beat, score.total_beats)) {
        push_issue(
            issues,
            ValidationSeverity.Error,
            "PHRASE_TOTAL_MISMATCH",
            `Final phrase ends at ${last.end_beat} but total_beats is ${score.total_beats}`,
            phrase_index = last.index,
            beat = last.end_beat,
        );
    }
}

function check_pickup_alignment(score: SongScore, issues: ValidationIssue[]) -> void {
    if (
        score.bar_starts != null
            || score.pickup_beats <= BEAT_TOL
            || score.beats_per_measure <= 0
            || score.total_beats <= BEAT_TOL
    ) {
        return;
    }
    let bar_len = score.beats_per_measure * 1.0;
    let full_final_ok = is_multiple_of(score.total_beats - score.pickup_beats, bar_len);
    let anacrusis_compensated_ok = is_multiple_of(score.total_beats, bar_len);
    if (!full_final_ok && !anacrusis_compensated_ok) {
        push_issue(
            issues,
            ValidationSeverity.Error,
            "PICKUP_ALIGNMENT",
            `total_beats (${score.total_beats}) does not align with pickup_beats (${score.pickup_beats}) and ${score.beats_per_measure}-beat measures`,
            measure_number = 0,
            beat = 0.0,
        );
    }

    let any_part_in_pickup = ALL_PARTS.some((part) -> {
        notes_for_part(score.parts, part).some((n) -> {
            n.start_beat < score.pickup_beats - BEAT_TOL
        })
    });
    if (!any_part_in_pickup) {
        push_issue(
            issues,
            ValidationSeverity.Error,
            "PICKUP_EMPTY",
            `pickup_beats is ${score.pickup_beats} but no part starts in [0, ${score.pickup_beats})`,
            measure_number = 0,
            beat = 0.0,
        );
    }
}

function check_note_timing_and_pitch(
    score: SongScore,
    part: PartName,
    note: NoteEvent,
    prev_start: float,
    prev_end: float,
    bounds: (int, int, int, int),
    issues: ValidationIssue[],
) -> void {
    let note_end = note.start_beat + note.duration_beat;
    if (note.duration_beat <= BEAT_TOL) {
        push_issue(
            issues,
            ValidationSeverity.Error,
            "NON_POSITIVE_DURATION",
            `${part_label(part)} note at beat ${note.start_beat} has non-positive duration ${note.duration_beat}`,
            part = part,
            phrase_index = note.phrase_index,
            beat = note.start_beat,
        );
    }
    if (note.start_beat < -BEAT_TOL) {
        push_issue(
            issues,
            ValidationSeverity.Error,
            "NEGATIVE_START_BEAT",
            `${part_label(part)} note starts before beat 0 (${note.start_beat})`,
            part = part,
            phrase_index = note.phrase_index,
            beat = note.start_beat,
        );
    }
    if (note_end > score.total_beats + BEAT_TOL) {
        push_issue(
            issues,
            ValidationSeverity.Error,
            "NOTE_EXCEEDS_TOTAL_BEATS",
            `${part_label(part)} note ends at ${note_end} past total_beats (${score.total_beats})`,
            part = part,
            phrase_index = note.phrase_index,
            beat = note.start_beat,
        );
    }
    if (prev_start >= 0.0 && note.start_beat < prev_start - BEAT_TOL) {
        push_issue(
            issues,
            ValidationSeverity.Error,
            "UNSORTED_NOTES",
            `${part_label(part)} note at ${note.start_beat} appears after ${prev_start}`,
            part = part,
            phrase_index = note.phrase_index,
            beat = note.start_beat,
        );
    } else if (prev_end >= 0.0 && note.start_beat < prev_end - BEAT_TOL) {
        push_issue(
            issues,
            ValidationSeverity.Error,
            "OVERLAPPING_NOTES",
            `${part_label(part)} note at ${note.start_beat} overlaps previous note ending at ${prev_end}`,
            part = part,
            phrase_index = note.phrase_index,
            beat = note.start_beat,
        );
    }

    let hard_min = bounds.0;
    let soft_min = bounds.1;
    let soft_max = bounds.2;
    let hard_max = bounds.3;
    if (
        note.midi < MIN_MIDI || note.midi > MAX_MIDI || note.midi < hard_min || note.midi > hard_max
    ) {
        push_issue(
            issues,
            ValidationSeverity.Error,
            "VOICE_RANGE_EXTREME",
            `${part_label(part)} MIDI ${note.midi} at beat ${note.start_beat} outside playable vocal bounds [${hard_min}, ${hard_max}]`,
            part = part,
            phrase_index = note.phrase_index,
            beat = note.start_beat,
        );
    } else if (note.midi < soft_min || note.midi > soft_max) {
        push_issue(
            issues,
            ValidationSeverity.Warning,
            "VOICE_RANGE_TESSITURA",
            `${part_label(part)} MIDI ${note.midi} at beat ${note.start_beat} outside standard choral range [${soft_min}, ${soft_max}]`,
            part = part,
            phrase_index = note.phrase_index,
            beat = note.start_beat,
        );
    }
}

function check_note_phrase_membership(
    score: SongScore,
    part: PartName,
    note: NoteEvent,
    issues: ValidationIssue[],
) -> void {
    if (note.phrase_index < 0 || note.phrase_index >= score.phrases.length()) {
        push_issue(
            issues,
            ValidationSeverity.Error,
            "INVALID_PHRASE_INDEX",
            `${part_label(part)} note at beat ${note.start_beat} references missing phrase_index ${note.phrase_index}`,
            part = part,
            phrase_index = note.phrase_index,
            beat = note.start_beat,
        );
        return;
    }
    let phrase = score.phrases[note.phrase_index];
    let note_end = note.start_beat + note.duration_beat;
    if (note.start_beat < phrase.start_beat - BEAT_TOL || note_end > phrase.end_beat + BEAT_TOL) {
        push_issue(
            issues,
            ValidationSeverity.Error,
            "PHRASE_SEAM_CROSSING",
            `${part_label(part)} note [${note.start_beat}, ${note_end}] crosses phrase ${phrase.index} bounds [${phrase.start_beat}, ${phrase.end_beat}]`,
            part = part,
            phrase_index = note.phrase_index,
            beat = note.start_beat,
        );
    }
}

function check_voice_notes_and_ranges(
    score: SongScore,
    part: PartName,
    issues: ValidationIssue[],
) -> void {
    let notes = notes_for_part(score.parts, part);
    if (notes.length() == 0) {
        push_issue(
            issues,
            ValidationSeverity.Error,
            "EMPTY_PART",
            `${part_label(part)} has no notes`,
            part = part,
        );
        return;
    }
    let bounds = voice_range_bounds(part);
    let prev_end = -1.0;
    let prev_start = -1.0;

    for (let note in notes) {
        check_note_timing_and_pitch(score, part, note, prev_start, prev_end, bounds, issues);
        check_note_phrase_membership(score, part, note, issues);
        prev_start = note.start_beat;
        prev_end = note.start_beat + note.duration_beat;
    }
}

function mean_midi(notes: NoteEvent[]) -> float? {
    if (notes.length() == 0) {
        return null;
    }
    let weighted_sum = 0.0;
    let total_dur = 0.0;
    for (let n in notes) {
        weighted_sum += n.midi * 1.0 * n.duration_beat;
        total_dur += n.duration_beat;
    }
    if (total_dur <= BEAT_TOL) {
        return null;
    }
    weighted_sum / total_dur
}

function check_voice_pair_crossing(
    upper_part: PartName,
    upper_notes: NoteEvent[],
    lower_part: PartName,
    lower_notes: NoteEvent[],
    issues: ValidationIssue[],
) -> void {
    let upper_mean = mean_midi(upper_notes);
    let lower_mean = mean_midi(lower_notes);
    if (upper_mean != null && lower_mean != null && lower_mean > upper_mean + 0.5) {
        push_issue(
            issues,
            ValidationSeverity.Error,
            "VOICE_MEAN_INVERSION",
            `${part_label(lower_part)} mean pitch (${lower_mean.round()}) sits above ${part_label(upper_part)} (${upper_mean.round()}) — likely octave transposition error`,
            part = lower_part,
        );
    }

    let ui = 0;
    let li = 0;
    let warning_count = 0;
    while (ui < upper_notes.length() && li < lower_notes.length()) {
        let u = upper_notes[ui];
        let l = lower_notes[li];
        let u_end = u.start_beat + u.duration_beat;
        let l_end = l.start_beat + l.duration_beat;
        let overlap_start = if (u.start_beat > l.start_beat) {
            u.start_beat
        } else {
            l.start_beat
        };
        let overlap_end = if (u_end < l_end) { u_end } else { l_end };

        if (overlap_end - overlap_start > BEAT_TOL && l.midi > u.midi) {
            let gap = l.midi - u.midi;
            if (gap >= SEVERE_CROSSING_SEMITONES) {
                push_issue(
                    issues,
                    // Printed hymns do cross this far, so a person decides; octave slips still fail VOICE_MEAN_INVERSION.
                    ValidationSeverity.Warning,
                    "SEVERE_VOICE_CROSSING",
                    `${part_label(lower_part)} (${l.midi}) crosses ${gap} semitones above ${part_label(upper_part)} (${u.midi}) at beat ${overlap_start}`,
                    part = lower_part,
                    phrase_index = l.phrase_index,
                    beat = overlap_start,
                );
            } else if (warning_count < 6) {
                warning_count += 1;
                push_issue(
                    issues,
                    ValidationSeverity.Warning,
                    "VOICE_CROSSING",
                    `${part_label(lower_part)} (${l.midi}) crosses ${gap} semitone(s) above ${part_label(upper_part)} (${u.midi}) at beat ${overlap_start}`,
                    part = lower_part,
                    phrase_index = l.phrase_index,
                    beat = overlap_start,
                );
            }
        }
        if (u_end <= l_end + BEAT_TOL) {
            ui += 1;
        } else {
            li += 1;
        }
    }
}

function check_voice_crossings(score: SongScore, issues: ValidationIssue[]) -> void {
    check_voice_pair_crossing(
        PartName.Soprano,
        score.parts.Soprano,
        PartName.Alto,
        score.parts.Alto,
        issues,
    );
    check_voice_pair_crossing(
        PartName.Alto,
        score.parts.Alto,
        PartName.Tenor,
        score.parts.Tenor,
        issues,
    );
    check_voice_pair_crossing(
        PartName.Tenor,
        score.parts.Tenor,
        PartName.Bass,
        score.parts.Bass,
        issues,
    );
}

function build_measures(score: SongScore) -> (int, float, float)[] {
    let measures: (int, float, float)[] = [];
    if (score.beats_per_measure <= 0 || score.total_beats <= BEAT_TOL) {
        return measures;
    }
    let bar_len = score.beats_per_measure * 1.0;
    let cursor = 0.0;
    if (score.pickup_beats > BEAT_TOL) {
        let pickup_end = if (score.pickup_beats < score.total_beats) {
            score.pickup_beats
        } else {
            score.total_beats
        };
        measures.push((0, 0.0, pickup_end));
        cursor = pickup_end;
    }
    let m_num = 1;
    let bar_starts = score.bar_starts ?? [];
    if (bar_starts.length() > 0) {
        for (let next in bar_starts.slice(1, bar_starts.length()).concat([score.total_beats])) {
            measures.push((m_num, cursor, next));
            cursor = next;
            m_num += 1;
        }
        return measures;
    }
    while (cursor < score.total_beats - BEAT_TOL) {
        let raw_end = cursor + bar_len;
        let m_end = if (raw_end < score.total_beats) {
            raw_end
        } else {
            score.total_beats
        };
        measures.push((m_num, cursor, m_end));
        cursor = m_end;
        m_num += 1;
    }
    measures
}

function sum_part_in_measure(
    notes: NoteEvent[],
    part: PartName,
    m_num: int,
    m_start: float,
    m_end: float,
    expected: float,
    issues: ValidationIssue[],
) -> float {
    let sum = 0.0;
    for (let note in notes) {
        if (note.start_beat < m_start - BEAT_TOL || note.start_beat >= m_end - BEAT_TOL) {
            continue;
        }
        let n_end = note.start_beat + note.duration_beat;
        if (n_end > m_end + BEAT_TOL) {
            push_issue(
                issues,
                ValidationSeverity.Error,
                "BARLINE_CROSSING",
                `${part_label(part)} note at beat ${note.start_beat} crosses measure ${m_num} barline (${m_end}); split tied notes with articulated = false`,
                part = part,
                measure_number = m_num,
                phrase_index = note.phrase_index,
                beat = note.start_beat,
            );
        }
        let clipped_end = if (n_end < m_end) { n_end } else { m_end };
        sum += clipped_end - note.start_beat;
    }
    if (sum > expected + BEAT_TOL) {
        push_issue(
            issues,
            ValidationSeverity.Error,
            "MEASURE_BEAT_OVERFLOW",
            `${part_label(part)} measure ${m_num} sums to ${sum} beats (> ${expected})`,
            part = part,
            measure_number = m_num,
            beat = m_start,
        );
    }
    sum
}

function report_measure_deficit(
    score: SongScore,
    part: PartName,
    m_num: int,
    m_start: float,
    sum: float,
    max_sum: float,
    expected: float,
    issues: ValidationIssue[],
) -> void {
    if (sum <= BEAT_TOL) {
        if (max_sum > BEAT_TOL) {
            push_issue(
                issues,
                ValidationSeverity.Warning,
                "MEASURE_WHOLE_REST",
                `${part_label(part)} rests through measure ${m_num}`,
                part = part,
                measure_number = m_num,
                beat = m_start,
            );
        }
        return;
    }
    if (sum >= expected - BEAT_TOL) {
        return;
    }
    let missing = expected - sum;
    // Hymns do print rests in one voice, so a clean gap is only a warning: never make a rest a held note.
    if (!is_multiple_of(missing, 0.5)) {
        push_issue(
            issues,
            ValidationSeverity.Error,
            "MEASURE_BEAT_SUM_MISMATCH",
            `${part_label(part)} measure ${m_num} sums to ${sum} beats, expected ${expected}`,
            part = part,
            measure_number = m_num,
            beat = m_start,
        );
    } else {
        push_issue(
            issues,
            ValidationSeverity.Warning,
            "MEASURE_HAS_REST",
            `${part_label(part)} measure ${m_num} sums to ${sum} of ${expected} beats (rest detected)`,
            part = part,
            measure_number = m_num,
            beat = m_start,
        );
    }
}

function check_measures(score: SongScore, issues: ValidationIssue[]) -> int {
    let measures = build_measures(score);
    for (let m in measures) {
        let m_num = m.0;
        let m_start = m.1;
        let m_end = m.2;
        let expected = m_end - m_start;
        let part_sums: map<string, float> = {};
        let max_sum = 0.0;

        for (let part in ALL_PARTS) {
            let sum = sum_part_in_measure(
                notes_for_part(score.parts, part),
                part,
                m_num,
                m_start,
                m_end,
                expected,
                issues,
            );
            if (sum > max_sum) {
                max_sum = sum;
            }
            part_sums.set(part_label(part), sum);
        }

        for (let part in ALL_PARTS) {
            let sum = part_sums.get(part_label(part)) ?? 0.0;
            report_measure_deficit(score, part, m_num, m_start, sum, max_sum, expected, issues);
        }
    }
    measures.length()
}

function has_articulated_onset_near(onsets: float[], beat: float) -> bool {
    onsets.some((b) -> { approx_eq(b, beat, tol = ONSET_MATCH_TOL) })
}

function check_syllables(
    score: SongScore,
    number: int,
    syllables: SyllableAnchor[],
    onsets: float[],
    issues: ValidationIssue[],
) -> void {
    let prev_beat = -1.0;

    for (let syl in syllables) {
        if (!syl.text.trim()) {
            push_issue(
                issues,
                ValidationSeverity.Error,
                "EMPTY_SYLLABLE_TEXT",
                `Verse ${number} has an empty syllable at beat ${syl.start_beat}`,
                beat = syl.start_beat,
            );
        }
        if (syl.start_beat < -BEAT_TOL || syl.start_beat >= score.total_beats + BEAT_TOL) {
            push_issue(
                issues,
                ValidationSeverity.Error,
                "SYLLABLE_OUT_OF_BOUNDS",
                `Verse ${number} syllable "${syl.text}" beat ${syl.start_beat} outside [0, ${score.total_beats})`,
                beat = syl.start_beat,
            );
        }
        if (prev_beat >= 0.0 && syl.start_beat <= prev_beat + 0.01) {
            push_issue(
                issues,
                ValidationSeverity.Error,
                "SYLLABLE_ORDER_OR_DUPLICATE",
                `Verse ${number} syllable "${syl.text}" beat ${syl.start_beat} is not strictly after ${prev_beat}`,
                beat = syl.start_beat,
            );
        }
        prev_beat = syl.start_beat;

        if (!has_articulated_onset_near(onsets, syl.start_beat)) {
            push_issue(
                issues,
                ValidationSeverity.Error,
                "ORPHAN_SYLLABLE",
                `Verse ${number} syllable "${syl.text}" at beat ${syl.start_beat} does not align with an articulated note onset`,
                beat = syl.start_beat,
            );
        }
    }
}

function check_single_verse(
    score: SongScore,
    verse: VerseLyrics,
    soprano_onsets: float[],
    all_onsets: float[],
    issues: ValidationIssue[],
) -> void {
    if (verse.syllables.length() == 0) {
        push_issue(
            issues,
            ValidationSeverity.Error,
            "EMPTY_VERSE_SYLLABLES",
            `Verse ${verse.verse_number} has no syllables`,
        );
        return;
    }

    let onset_pool = if (score.is_strophic) {
        soprano_onsets
    } else {
        all_onsets
    };
    check_syllables(score, verse.verse_number, verse.syllables, onset_pool, issues);
    for (let own in verse.own_words ?? []) {
        for (let part in own.parts) {
            let onsets = notes_for_part(score.parts, part)
                .filter((n) -> { n.articulated })
                .map((n) -> { n.start_beat });
            check_syllables(score, verse.verse_number, own.syllables, onsets, issues);
        }
        let inside = own.syllables.every((s) -> {
            s.start_beat >= own.start_beat && s.start_beat < own.end_beat
        });
        if (own.start_beat >= own.end_beat || own.parts.length() == 0 || !inside) {
            push_issue(
                issues,
                ValidationSeverity.Error,
                "OWN_WORDS_INVALID",
                `Verse ${verse.verse_number} own words need voices, and beats from ${own.start_beat} to ${own.end_beat} around every syllable`,
                beat = own.start_beat,
            );
        }
    }

    if (score.is_strophic && verse.syllables.length() > soprano_onsets.length()) {
        push_issue(
            issues,
            ValidationSeverity.Error,
            "SYLLABLE_NOTE_MISMATCH",
            `Verse ${verse.verse_number} has ${verse.syllables.length()} syllables but Soprano only has ${soprano_onsets.length()} articulated notes`,
        );
    } else if (score.is_strophic && verse.syllables.length() * 2 < soprano_onsets.length()) {
        push_issue(
            issues,
            ValidationSeverity.Warning,
            "SPARSE_SYLLABLES",
            `Verse ${verse.verse_number} has only ${verse.syllables.length()} syllables for ${soprano_onsets.length()} articulated Soprano notes`,
        );
    }
}

function check_lyrics(score: SongScore, issues: ValidationIssue[]) -> void {
    if (score.verses.length() == 0) {
        return;
    }
    let soprano_onsets =
        score.parts.Soprano.filter((n) -> { n.articulated }).map((n) -> { n.start_beat });
    let all_onsets = ALL_PARTS.flat_map((p) -> {
        notes_for_part(score.parts, p)
            .filter((n) -> { n.articulated })
            .map((n) -> { n.start_beat })
    });

    let seen_verses: map<int, bool> = {};
    for (let verse in score.verses) {
        if (verse.verse_number < 1) {
            push_issue(
                issues,
                ValidationSeverity.Error,
                "INVALID_VERSE_NUMBER",
                `verse_number must be >= 1, got ${verse.verse_number}`,
            );
        }
        if (seen_verses.get(verse.verse_number) ?? false) {
            push_issue(
                issues,
                ValidationSeverity.Error,
                "DUPLICATE_VERSE_NUMBER",
                `Duplicate verse_number ${verse.verse_number}`,
            );
        }
        seen_verses.set(verse.verse_number, true);
        check_single_verse(score, verse, soprano_onsets, all_onsets, issues);
    }
}

/// Checks one set of notes and the verses sung to it. Returns the number of measures.
function check_music(score: SongScore, issues: ValidationIssue[]) -> int {
    check_pickup_alignment(score, issues);
    for (let part in ALL_PARTS) {
        check_voice_notes_and_ranges(score, part, issues);
    }
    check_voice_crossings(score, issues);
    let measure_count = check_measures(score, issues);
    check_lyrics(score, issues);
    measure_count
}

/// Validates a canonical SongScore against all musical, rhythmic, range, seam, and lyric invariants.
function validate_song_score(score: SongScore) -> ValidationReport throws never {
    let issues: ValidationIssue[] = [];
    check_metadata_bounds(score, issues);
    check_bar_starts(score, issues);
    check_phrases(score, issues);

    let own_music: map<int, bool> = {};
    for (let music in score.verse_music ?? []) {
        for (let number in music.verses) {
            let known = score.verses.some((v) -> { v.verse_number == number });
            if (!known || (own_music.get(number) ?? false)) {
                push_issue(
                    issues,
                    ValidationSeverity.Error,
                    "VERSE_MUSIC_INVALID",
                    `verse_music must name each verse once and only verses of the song, got ${number}`,
                );
            }
            own_music.set(number, true);
        }
        check_music(
            SongScore {
                ...score,
                parts: music.parts,
                verses: score.verses.filter((v) -> { music.verses.some((n) -> { n == v.verse_number }) }),
                verse_music: null,
            },
            issues,
        );
    }
    let measure_count = check_music(
        SongScore {
            ...score,
            verses: score.verses.filter((v) -> { !(own_music.get(v.verse_number) ?? false) }),
        },
        issues,
    );

    let error_count = issues
        .filter((i) -> { i.severity == ValidationSeverity.Error })
        .length();
    let warning_count = issues.length() - error_count;

    ValidationReport {
        is_valid: error_count == 0,
        error_count: error_count,
        warning_count: warning_count,
        measure_count: measure_count,
        issues: issues,
    }
}

/// Parses raw LLM or JSON text into a SongScore via Schema-Aligned Parsing and validates invariants.
function ParseAndValidateSongScore(raw_text: string) -> ParsedSongScore
    throws baml.errors.ParseError
{
    let score = baml.sap.parse<SongScore>(raw_text);
    let report = validate_song_score(score);
    ParsedSongScore {
        score: score,
        report: report,
    }
}

/// Builds lightweight SongSummary metadata from a canonical SongScore.
function summarize_song(score: SongScore, r2_key: string? = null, version: int = 1) -> SongSummary
    throws never
{
    let has_captions = score.phrases.some((p) -> {
        let cap = p.caption;
        cap != null && cap.trim().length() > 0
    });
    SongSummary {
        slug: score.slug,
        title: score.title,
        tune_name: score.tune_name,
        composer: score.composer,
        key_tonic_pc: score.key_tonic_pc,
        mode: score.mode,
        default_bpm: score.default_bpm,
        is_strophic: score.is_strophic,
        has_lyrics: score.lyrics_enabled && (score.verses.length() > 0 || has_captions),
        verse_count: score.verses.length(),
        phrase_count: score.phrases.length(),
        r2_key: r2_key,
        version: version,
    }
}
