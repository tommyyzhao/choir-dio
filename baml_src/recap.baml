const POCKET_CENTS = 40.0;
const MIN_VOICING_CONFIDENCE = 0.5;
const MIN_VOCAL_HZ = 50.0;
const MAX_VOCAL_HZ = 1800.0;
const ONSET_GRACE_MS = 100.0;

function round_tenths(value: float) -> float {
    (value * 10.0).round() / 10.0
}

function safe_iround(value: float) -> int {
    value.iround() catch (e) {
        baml.errors.InvalidArgument => 0,
    }
}

/// Computes signed octave-equivalent pitch error in cents in [-600.0, 600.0].
function octave_equivalent_cents_delta(detected_hz: float, target_midi: int) -> float throws never {
    if (detected_hz <= 0.0) {
        return 0.0;
    }
    let detected_midi = 69.0 + 12.0 * (detected_hz / 440.0).log2();
    let raw_cents = (detected_midi - target_midi * 1.0) * 100.0;
    raw_cents - ((raw_cents + 600.0) / 1200.0).floor() * 1200.0
}

function is_scorable_sample(sample: PitchSample) -> bool {
    let hz = sample.detected_hz;
    if (hz == null) {
        return false;
    }
    hz >= MIN_VOCAL_HZ
        && hz <= MAX_VOCAL_HZ
        && sample.confidence >= MIN_VOICING_CONFIDENCE
        && !sample.is_bleed_uncertain
        && sample.ms_since_note_onset >= ONSET_GRACE_MS
}

function score_single_phrase(phrase: Phrase, samples: PitchSample[]) -> PhraseScore {
    let voiced = 0;
    let in_pocket = 0;
    let sum_abs_cents = 0.0;

    for (let s in samples) {
        if (s.phrase_index != phrase.index || !is_scorable_sample(s)) {
            continue;
        }
        let hz = s.detected_hz;
        if (hz == null) {
            continue;
        }
        let abs_cents = octave_equivalent_cents_delta(hz, s.midi_target).abs();
        voiced += 1;
        sum_abs_cents += abs_cents;
        if (abs_cents <= POCKET_CENTS) {
            in_pocket += 1;
        }
    }

    if (voiced == 0) {
        return PhraseScore {
            phrase_index: phrase.index,
            section_name: phrase.section_name,
            accuracy_pct: 0.0,
            voiced_frames: 0,
            in_pocket_frames: 0,
            mean_abs_cents: 0.0,
        };
    }

    PhraseScore {
        phrase_index: phrase.index,
        section_name: phrase.section_name,
        accuracy_pct: round_tenths(in_pocket * 100.0 / (voiced * 1.0)),
        voiced_frames: voiced,
        in_pocket_frames: in_pocket,
        mean_abs_cents: round_tenths(sum_abs_cents / (voiced * 1.0)),
    }
}

/// Scores raw PitchSample frames per phrase using octave-equivalent ±40¢ pocket and 100ms onset grace.
function score_pitch_samples(samples: PitchSample[], phrases: Phrase[]) -> PhraseScore[]
    throws never
{
    phrases.map((phrase) -> { score_single_phrase(phrase, samples) })
}

/// Selects the lowest-scoring voiced phrase for "Practice Weakest Phrase".
function select_weakest_phrase(phrase_scores: PhraseScore[]) -> PhraseScore? throws never {
    let best: PhraseScore? = null;
    for (let ps in phrase_scores) {
        if (ps.voiced_frames <= 0) {
            continue;
        }
        if (best == null) {
            best = ps;
            continue;
        }
        let lower_acc = ps.accuracy_pct < best.accuracy_pct;
        let tied_worse_cents =
            ps.accuracy_pct == best.accuracy_pct && ps.mean_abs_cents > best.mean_abs_cents;
        if (lower_acc || tied_worse_cents) {
            best = ps;
        }
    }
    best
}

function phrase_display_label(
    phrase_index: int,
    phrases: Phrase[],
    section_name: string?,
) -> string {
    let sec = section_name;
    if (sec != null && sec.trim()) {
        return `${sec} (Phrase ${phrase_index + 1})`;
    }
    if (phrase_index >= 0 && phrase_index < phrases.length()) {
        let p_sec = phrases[phrase_index].section_name;
        if (p_sec != null && p_sec.trim()) {
            return `${p_sec} (Phrase ${phrase_index + 1})`;
        }
    }
    `Phrase ${phrase_index + 1}`
}

function format_delta_pct(delta: float) -> string {
    let rounded = safe_iround(delta);
    if (rounded > 0) {
        `+${rounded}% personal best`
    } else if (rounded < 0) {
        `${rounded}% vs best`
    } else {
        "matched personal best"
    }
}

/// Computes end-of-run RecapSummary including weakest phrase and personal-best delta.
function compute_recap(
    run: PracticeRunInput,
    phrases: Phrase[],
    previous_best_pct: float? = null,
) -> RecapSummary throws never {
    if (!run.mic_enabled) {
        return RecapSummary {
            song_slug: run.song_slug,
            part: run.part,
            mic_enabled: false,
            accuracy_pct: 0.0,
            previous_best_pct: previous_best_pct,
            personal_best_delta: null,
            is_new_personal_best: false,
            phrase_scores: [],
            weakest_phrase_idx: null,
            weakest_phrase_label: null,
            total_voiced_frames: 0,
            summary_line: "Completed",
        };
    }

    let total_voiced = run.phrase_scores.reduce((acc, ps) -> { acc + ps.voiced_frames }, 0);
    let total_in_pocket = run.phrase_scores.reduce((acc, ps) -> { acc + ps.in_pocket_frames }, 0);
    let accuracy = if (total_voiced > 0) {
        round_tenths(total_in_pocket * 100.0 / (total_voiced * 1.0))
    } else {
        round_tenths(run.accuracy_pct ?? 0.0)
    };

    let delta = if (previous_best_pct != null) {
        round_tenths(accuracy - previous_best_pct)
    } else {
        null
    };
    let is_new_pb = if (previous_best_pct != null) {
        accuracy > previous_best_pct
    } else {
        total_voiced > 0 || accuracy > 0.0
    };

    let weakest = select_weakest_phrase(run.phrase_scores);
    let weakest_idx = if (weakest != null) {
        weakest.phrase_index
    } else {
        run.weakest_phrase_idx
    };
    let weakest_label = if (weakest != null) {
        phrase_display_label(weakest.phrase_index, phrases, weakest.section_name)
    } else if (weakest_idx != null) {
        phrase_display_label(weakest_idx, phrases, null)
    } else {
        null
    };

    let acc_int = safe_iround(accuracy);
    let summary_line = if (delta != null) {
        `${acc_int}% (${format_delta_pct(delta)})`
    } else {
        `${acc_int}% (First recorded run)`
    };

    RecapSummary {
        song_slug: run.song_slug,
        part: run.part,
        mic_enabled: true,
        accuracy_pct: accuracy,
        previous_best_pct: previous_best_pct,
        personal_best_delta: delta,
        is_new_personal_best: is_new_pb,
        phrase_scores: run.phrase_scores,
        weakest_phrase_idx: weakest_idx,
        weakest_phrase_label: weakest_label,
        total_voiced_frames: total_voiced,
        summary_line: summary_line,
    }
}

/// Scores raw PitchSample frames and immediately builds the RecapSummary.
function compute_recap_from_samples(
    song_slug: string,
    part: PartName,
    samples: PitchSample[],
    phrases: Phrase[],
    previous_best_pct: float? = null,
    tempo_scale: float = 1.0,
) -> RecapSummary throws never {
    let phrase_scores = score_pitch_samples(samples, phrases);
    let run = PracticeRunInput {
        song_slug: song_slug,
        part: part,
        mic_enabled: true,
        accuracy_pct: null,
        phrase_scores: phrase_scores,
        weakest_phrase_idx: null,
        tempo_scale: tempo_scale,
        completed_at: null,
    };
    compute_recap(run, phrases, previous_best_pct = previous_best_pct)
}

/// Aggregates safe anonymous per-part rehearsal counts into a Home community pulse strip.
function aggregate_home_pulse(
    service_slug: string,
    service_label: string,
    counts: PartPracticeCount[],
) -> HomePulse throws never {
    let totals: map<string, int> = {};
    for (let item in counts) {
        let key = part_label(item.part);
        let safe_count = if (item.count > 0) { item.count } else { 0 };
        totals.set(key, (totals.get(key) ?? 0) + safe_count);
    }

    let ordered = ALL_PARTS.map((p) -> {
        PartPracticeCount {
            part: p,
            count: totals.get(part_label(p)) ?? 0,
        }
    });
    let total = ordered.reduce((acc, c) -> { acc + c.count }, 0);
    let s_count = ordered[0].count;
    let a_count = ordered[1].count;
    let t_count = ordered[2].count;
    let b_count = ordered[3].count;
    let noun = if (total == 1) { "part" } else { "parts" };
    let display = `${total} ${noun} rehearsed for ${service_label} · Soprano ${s_count} · Alto ${a_count} · Tenor ${t_count} · Bass ${b_count}`;

    HomePulse {
        service_slug: service_slug,
        service_label: service_label,
        total_parts_rehearsed: total,
        by_part: ordered,
        display_text: display,
    }
}

function score_song_match(song: SongSummary, normalized_query: string, tokens: string[]) -> float {
    let title = song.title.to_lower_case();
    let tune = (song.tune_name ?? "").to_lower_case();
    let composer = (song.composer ?? "").to_lower_case();
    let slug = song.slug.to_lower_case();
    let services = (song.services ?? "").to_lower_case();

    let score = if (title == normalized_query) {
        100.0
    } else if (title.starts_with(normalized_query)) {
        60.0
    } else if (title.includes(normalized_query)) {
        40.0
    } else {
        0.0
    };

    let weighted_fields: (string, float)[] =
        [(title, 12.0), (tune, 8.0), (composer, 6.0), (slug, 4.0), (services, 6.0)];

    if (tune && tune.includes(normalized_query)) {
        score += 25.0;
    }
    if (composer && composer.includes(normalized_query)) {
        score += 20.0;
    }
    if (slug.includes(normalized_query)) {
        score += 15.0;
    }
    if (services && services.includes(normalized_query)) {
        score += 20.0;
    }

    let all_tokens_hit = tokens.every((tok) -> {
        let hit = false;
        for (let wf in weighted_fields) {
            if (wf.0 && wf.0.includes(tok)) {
                score += wf.1;
                hit = true;
            }
        }
        hit
    });
    if (tokens.length() > 1 && !all_tokens_hit) {
        return 0.0;
    }
    if (all_tokens_hit && tokens.length() > 1) {
        score += 20.0;
    }
    score
}

class SongSearchMatch {
    song: SongSummary,
    score: float,
}

/// Ranks archive songs against a search query across title, tune name, composer, and slug.
function search_songs(songs: SongSummary[], query: string) -> SongSummary[] throws never {
    let normalized = query.trim().to_lower_case();
    if (!normalized) {
        return songs;
    }
    let tokens = normalized.split(" ").filter((t) -> {
        t.trim().length() > 0
    });
    let matches = songs.filter_map((song) -> {
        let s = score_song_match(song, normalized, tokens);
        if (s > 0.0) {
            SongSearchMatch {
                song: song,
                score: s,
            }
        } else {
            null
        }
    });

    matches.sort_by((a, b) -> {
        if (a.score > b.score) {
            baml.ops.Ordering.Less
        } else if (a.score < b.score) {
            baml.ops.Ordering.Greater
        } else {
            a.song.title.to_lower_case().cmp(
                b.song.title.to_lower_case(),
            )
        }
    });
    matches.map((m) -> { m.song })
}
