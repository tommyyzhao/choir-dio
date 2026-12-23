//! Port of `baml_src/recap.baml`; `test/rules.node.test.ts` holds the two together.
use crate::model::*;

fn tenths(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

/// Signed pitch error in cents, octaves folded away, in [-600, 600].
pub fn cents(hz: f64, target_midi: i64) -> f64 {
    if hz <= 0.0 {
        return 0.0;
    }
    let raw = (69.0 + 12.0 * (hz / 440.0).log2() - target_midi as f64) * 100.0;
    raw - ((raw + 600.0) / 1200.0).floor() * 1200.0
}

fn weakest(scores: &[PhraseScore]) -> Option<&PhraseScore> {
    let mut best: Option<&PhraseScore> = None;
    for s in scores.iter().filter(|s| s.voiced_frames > 0) {
        if best.is_none_or(|b| {
            s.accuracy_pct < b.accuracy_pct
                || (s.accuracy_pct == b.accuracy_pct && s.mean_abs_cents > b.mean_abs_cents)
        }) {
            best = Some(s);
        }
    }
    best
}

fn phrase_label(index: i64, phrases: &[Phrase], section: Option<&str>) -> String {
    let named = |s: &&str| !s.trim().is_empty();
    let own = || {
        let p = phrases.get(usize::try_from(index).ok()?)?;
        p.section_name.as_deref().filter(named)
    };
    match section.filter(named).or_else(own) {
        Some(s) => format!("{s} (Phrase {})", index + 1),
        None => format!("Phrase {}", index + 1),
    }
}

pub fn recap(run: Run, phrases: &[Phrase], previous: Option<f64>) -> Recap {
    let mut out = Recap {
        song_slug: run.song_slug,
        part: run.part,
        mic_enabled: run.mic_enabled,
        accuracy_pct: 0.0,
        previous_best_pct: previous,
        personal_best_delta: None,
        is_new_personal_best: false,
        phrase_scores: vec![],
        weakest_phrase_idx: None,
        weakest_phrase_label: None,
        total_voiced_frames: 0,
        summary_line: "Completed".into(),
    };
    if !run.mic_enabled {
        return out;
    }
    let voiced: i64 = run.phrase_scores.iter().map(|p| p.voiced_frames).sum();
    let hits: i64 = run.phrase_scores.iter().map(|p| p.in_pocket_frames).sum();
    let accuracy = tenths(if voiced > 0 {
        hits as f64 * 100.0 / voiced as f64
    } else {
        run.accuracy_pct.unwrap_or(0.0)
    });
    let delta = previous.map(|p| tenths(accuracy - p));
    let low = weakest(&run.phrase_scores);
    let index = low.map(|p| p.phrase_index).or(run.weakest_phrase_idx);
    let versus = match delta.map(|d| d.round() as i64) {
        None => "First recorded run".into(),
        Some(d) if d > 0 => format!("+{d}% personal best"),
        Some(d) if d < 0 => format!("{d}% vs best"),
        _ => "matched personal best".into(),
    };
    out.weakest_phrase_label =
        index.map(|i| phrase_label(i, phrases, low.and_then(|p| p.section_name.as_deref())));
    out.weakest_phrase_idx = index;
    out.accuracy_pct = accuracy;
    out.personal_best_delta = delta;
    out.is_new_personal_best = previous.map_or(voiced > 0 || accuracy > 0.0, |p| accuracy > p);
    out.total_voiced_frames = voiced;
    out.summary_line = format!("{}% ({versus})", accuracy.round() as i64);
    out.phrase_scores = run.phrase_scores;
    out
}

pub fn pulse(service_slug: String, service_label: String, counts: &[PartCount]) -> Pulse {
    let of = |part: Part| counts.iter().filter(|c| c.part == part).map(|c| c.count.max(0)).sum();
    let [s, a, t, b]: [i64; 4] = PARTS.map(of);
    let total = s + a + t + b;
    let noun = if total == 1 { "part" } else { "parts" };
    Pulse {
        display_text: format!("{total} {noun} rehearsed for {service_label} · Soprano {s} · Alto {a} · Tenor {t} · Bass {b}"),
        service_slug,
        service_label,
        total_parts_rehearsed: total,
        by_part: PARTS.into_iter().zip([s, a, t, b]).map(|(part, count)| PartCount { part, count }).collect(),
    }
}

fn match_score(song: &SongSummary, query: &str, tokens: &[&str]) -> f64 {
    let low = |s: &Option<String>| s.as_deref().unwrap_or("").to_lowercase();
    let title = song.title.to_lowercase();
    let (tune, composer, services) = (low(&song.tune_name), low(&song.composer), low(&song.services));
    let slug = song.slug.to_lowercase();
    let mut score = if title == query {
        100.0
    } else if title.starts_with(query) {
        60.0
    } else if title.contains(query) {
        40.0
    } else {
        0.0
    };
    for (field, weight) in [(&tune, 25.0), (&composer, 20.0), (&slug, 15.0), (&services, 20.0)] {
        if field.contains(query) {
            score += weight;
        }
    }
    let fields = [(&title, 12.0), (&tune, 8.0), (&composer, 6.0), (&slug, 4.0), (&services, 6.0)];
    for token in tokens {
        let gained: f64 = fields.iter().filter(|(f, _)| f.contains(token)).map(|(_, w)| w).sum();
        if gained == 0.0 {
            return if tokens.len() > 1 { 0.0 } else { score };
        }
        score += gained;
    }
    score + if tokens.len() > 1 { 20.0 } else { 0.0 }
}

pub fn search(songs: Vec<SongSummary>, query: &str) -> Vec<SongSummary> {
    let query = query.trim().to_lowercase();
    if query.is_empty() {
        return songs;
    }
    let tokens: Vec<&str> = query.split(' ').filter(|t| !t.trim().is_empty()).collect();
    let mut found: Vec<(f64, String, SongSummary)> = songs
        .into_iter()
        .map(|s| (match_score(&s, &query, &tokens), s.title.to_lowercase(), s))
        .filter(|m| m.0 > 0.0)
        .collect();
    found.sort_by(|a, b| b.0.total_cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    found.into_iter().map(|m| m.2).collect()
}
