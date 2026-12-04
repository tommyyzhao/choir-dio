client HymnTranscriberBase = google.GeminiClient.new(
    model = "gemini-2.5-pro",
    api_key = env.GEMINI_API_KEY,
    temperature = 0.1,
);

client HymnTranscriber = ai.clients.Retry.new(inner = HymnTranscriberBase, max_attempts = 3);

/// Transcribes a scanned 4-part SATB hymnal page image into a canonical SongScore.
function ExtractHymnPage(
    page_image: image,
    page_number: int,
    service_hint: string? = null,
) -> SongScore {
    client: HymnTranscriber
    prompt: `
        You are an expert choral music engraver transcribing scanned hymnal page ${page_number}.
        Service context: ${service_hint ?? "general hymnal page"}
        Carefully inspect the score image:
        ${page_image}

        Transcription rules (every invariant is checked deterministically):
        1. Beat timeline starts at start_beat = 0.0. If there is a pickup/anacrusis, set pickup_beats to its duration so the pickup occupies [0.0, pickup_beats) and bar 1 beat 1 begins at pickup_beats.
        2. Represent all four voices (Soprano, Alto, Tenor, Bass) in concert MIDI pitch (middle C = C4 = 60). Read treble-8vb or bass clefs accurately so Tenor sits in C3..A4 (MIDI 48..69) rather than an octave too high.
        3. Apply key signature accidentals plus inline measure accidentals accurately throughout each measure.
        4. Split any note tied across a barline or beat boundary into consecutive NoteEvents inside each measure, with articulated = true on the onset and articulated = false on tied continuations.
        5. Divide the piece into contiguous Phrases covering [0.0, total_beats] with zero gaps; every phrase loop seam must start on an articulated note (articulated = true).
        6. For strophic hymns, extract each verse into VerseLyrics with SyllableAnchors aligned to articulated note onsets (set hyphen_next = true when hyphenated to the next syllable, and omit the trailing hyphen from text).

        ${ctx.output_format()}
    `
}

/// Repairs a candidate SongScore JSON against deterministic ValidationReport issues using the source page scan.
function RepairHymnScore(
    page_image: image,
    candidate_json: string,
    report: ValidationReport,
) -> SongScore {
    client: HymnTranscriber
    prompt: `
        You are repairing an SATB hymn transcription against deterministic musical validation errors.
        Inspect the original hymnal page image:
        ${page_image}

        Candidate SongScore JSON:
        ${candidate_json}

        ValidationReport (${report.error_count} errors, ${report.warning_count} warnings):
        ${baml.json.stringify(report.issues, indent = 2)}

        Fix every Error-severity issue (and any obvious range/crossing/barline/syllable discrepancy) while keeping already-valid measures, pitches, and lyrics faithful to the scanned score.

        ${ctx.output_format()}
    `
}
