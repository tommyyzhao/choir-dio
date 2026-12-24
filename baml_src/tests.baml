function sample_valid_pickup_hymn() -> SongScore {
    SongScore {
        slug: "mini-pickup-hymn",
        title: "Mini Pickup Hymn",
        tune_name: "TEST TUNE",
        composer: "Traditional",
        key_tonic_pc: 4,
        mode: "minor",
        beats_per_measure: 4,
        beat_unit: 4,
        pickup_beats: 1.0,
        default_bpm: 96,
        total_beats: 8.0,
        is_strophic: true,
        lyrics_enabled: true,
        phrases: [
            Phrase {
                index: 0,
                start_beat: 0.0,
                end_beat: 8.0,
                section_name: "Verse",
                caption: "O come, Em-man-u-el",
            },
        ],
        parts: VoiceParts {
            Soprano: [
                NoteEvent {
                    start_beat: 0.0,
                    duration_beat: 1.0,
                    midi: 64,
                    articulated: true,
                    phrase_index: 0,
                },
                NoteEvent {
                    start_beat: 1.0,
                    duration_beat: 1.0,
                    midi: 67,
                    articulated: true,
                    phrase_index: 0,
                },
                NoteEvent {
                    start_beat: 2.0,
                    duration_beat: 1.0,
                    midi: 71,
                    articulated: true,
                    phrase_index: 0,
                },
                NoteEvent {
                    start_beat: 3.0,
                    duration_beat: 1.0,
                    midi: 71,
                    articulated: true,
                    phrase_index: 0,
                },
                NoteEvent {
                    start_beat: 4.0,
                    duration_beat: 1.0,
                    midi: 71,
                    articulated: true,
                    phrase_index: 0,
                },
                NoteEvent {
                    start_beat: 5.0,
                    duration_beat: 1.0,
                    midi: 69,
                    articulated: true,
                    phrase_index: 0,
                },
                NoteEvent {
                    start_beat: 6.0,
                    duration_beat: 2.0,
                    midi: 67,
                    articulated: true,
                    phrase_index: 0,
                },
            ],
            Alto: [
                NoteEvent {
                    start_beat: 0.0,
                    duration_beat: 1.0,
                    midi: 59,
                    articulated: true,
                    phrase_index: 0,
                },
                NoteEvent {
                    start_beat: 1.0,
                    duration_beat: 1.0,
                    midi: 64,
                    articulated: true,
                    phrase_index: 0,
                },
                NoteEvent {
                    start_beat: 2.0,
                    duration_beat: 2.0,
                    midi: 67,
                    articulated: true,
                    phrase_index: 0,
                },
                NoteEvent {
                    start_beat: 4.0,
                    duration_beat: 1.0,
                    midi: 67,
                    articulated: true,
                    phrase_index: 0,
                },
                NoteEvent {
                    start_beat: 5.0,
                    duration_beat: 1.0,
                    midi: 64,
                    articulated: true,
                    phrase_index: 0,
                },
                NoteEvent {
                    start_beat: 6.0,
                    duration_beat: 2.0,
                    midi: 64,
                    articulated: true,
                    phrase_index: 0,
                },
            ],
            Tenor: [
                NoteEvent {
                    start_beat: 0.0,
                    duration_beat: 1.0,
                    midi: 55,
                    articulated: true,
                    phrase_index: 0,
                },
                NoteEvent {
                    start_beat: 1.0,
                    duration_beat: 1.0,
                    midi: 59,
                    articulated: true,
                    phrase_index: 0,
                },
                NoteEvent {
                    start_beat: 2.0,
                    duration_beat: 2.0,
                    midi: 62,
                    articulated: true,
                    phrase_index: 0,
                },
                NoteEvent {
                    start_beat: 4.0,
                    duration_beat: 1.0,
                    midi: 62,
                    articulated: true,
                    phrase_index: 0,
                },
                NoteEvent {
                    start_beat: 5.0,
                    duration_beat: 1.0,
                    midi: 60,
                    articulated: true,
                    phrase_index: 0,
                },
                NoteEvent {
                    start_beat: 6.0,
                    duration_beat: 2.0,
                    midi: 59,
                    articulated: true,
                    phrase_index: 0,
                },
            ],
            Bass: [
                NoteEvent {
                    start_beat: 0.0,
                    duration_beat: 1.0,
                    midi: 52,
                    articulated: true,
                    phrase_index: 0,
                },
                NoteEvent {
                    start_beat: 1.0,
                    duration_beat: 1.0,
                    midi: 52,
                    articulated: true,
                    phrase_index: 0,
                },
                NoteEvent {
                    start_beat: 2.0,
                    duration_beat: 2.0,
                    midi: 47,
                    articulated: true,
                    phrase_index: 0,
                },
                NoteEvent {
                    start_beat: 4.0,
                    duration_beat: 1.0,
                    midi: 55,
                    articulated: true,
                    phrase_index: 0,
                },
                NoteEvent {
                    start_beat: 5.0,
                    duration_beat: 1.0,
                    midi: 57,
                    articulated: true,
                    phrase_index: 0,
                },
                NoteEvent {
                    start_beat: 6.0,
                    duration_beat: 2.0,
                    midi: 52,
                    articulated: true,
                    phrase_index: 0,
                },
            ],
        },
        verses: [
            VerseLyrics {
                verse_number: 1,
                syllables: [
                    SyllableAnchor {
                        start_beat: 0.0,
                        text: "O",
                        hyphen_next: false,
                    },
                    SyllableAnchor {
                        start_beat: 1.0,
                        text: "come,",
                        hyphen_next: false,
                    },
                    SyllableAnchor {
                        start_beat: 2.0,
                        text: "O",
                        hyphen_next: false,
                    },
                    SyllableAnchor {
                        start_beat: 3.0,
                        text: "come,",
                        hyphen_next: false,
                    },
                    SyllableAnchor {
                        start_beat: 4.0,
                        text: "Em",
                        hyphen_next: true,
                    },
                    SyllableAnchor {
                        start_beat: 5.0,
                        text: "man",
                        hyphen_next: true,
                    },
                    SyllableAnchor {
                        start_beat: 6.0,
                        text: "uel",
                        hyphen_next: false,
                    },
                ],
            },
        ],
    }
}

testset "validation" {
    test "valid pickup hymn passes with zero errors" {
        let report = validate_song_score(sample_valid_pickup_hymn());
        assert.is_true(report.is_valid);
        assert.equal(report.error_count, 0);
        assert.equal(report.measure_count, 3)
    }

    test "broken note length in tenor fails measure beat sum" {
        let base = sample_valid_pickup_hymn();
        let bad_tenor = base.parts.Tenor.slice(0, base.parts.Tenor.length());
        bad_tenor[5] = NoteEvent {
            ...bad_tenor[5],
            duration_beat: 1.7,
        };
        let bad = SongScore {
            ...base,
            parts: VoiceParts {
                ...base.parts,
                Tenor: bad_tenor,
            },
        };
        let report = validate_song_score(bad);
        assert.is_true(!report.is_valid);
        assert.is_true(report.issues.some((i) -> {
            i.code == "MEASURE_BEAT_SUM_MISMATCH"
                && i.part == PartName.Tenor
                && i.measure_number == 2
        }))
    }

    test "tenor octave error triggers range and crossing inversion errors" {
        let base = sample_valid_pickup_hymn();
        let high_tenor = base.parts.Tenor.map((n) -> {
            NoteEvent {
                ...n,
                midi: n.midi + 12,
            }
        });
        let bad = SongScore {
            ...base,
            parts: VoiceParts {
                ...base.parts,
                Tenor: high_tenor,
            },
        };
        let report = validate_song_score(bad);
        assert.is_true(!report.is_valid);
        assert.is_true(
            report.issues.some((i) -> { i.code == "VOICE_MEAN_INVERSION" }),
        )
    }

    test "barline crossing without tie split is rejected" {
        let base = sample_valid_pickup_hymn();
        let bad_bass = [
            NoteEvent {
                start_beat: 0.0,
                duration_beat: 1.0,
                midi: 52,
                articulated: true,
                phrase_index: 0,
            },
            NoteEvent {
                start_beat: 1.0,
                duration_beat: 5.0,
                midi: 52,
                articulated: true,
                phrase_index: 0,
            },
            NoteEvent {
                start_beat: 6.0,
                duration_beat: 2.0,
                midi: 52,
                articulated: true,
                phrase_index: 0,
            },
        ];
        let bad = SongScore {
            ...base,
            parts: VoiceParts {
                ...base.parts,
                Bass: bad_bass,
            },
        };
        let report = validate_song_score(bad);
        assert.is_true(!report.is_valid);
        assert.is_true(report.issues.some((i) -> {
            i.code == "BARLINE_CROSSING" && i.part == PartName.Bass
        }))
    }

    test "orphan syllable is rejected; a note tied into a phrase is not" {
        let base = sample_valid_pickup_hymn();
        let bad_sop = base.parts.Soprano.slice(0, base.parts.Soprano.length());
        bad_sop[0] = NoteEvent {
            ...bad_sop[0],
            articulated: false,
        };
        let bad_verses = [
            VerseLyrics {
                verse_number: 1,
                syllables: [
                    SyllableAnchor {
                        start_beat: 0.5,
                        text: "bad",
                        hyphen_next: false,
                    },
                ],
            },
        ];
        let bad = SongScore {
            ...base,
            parts: VoiceParts {
                ...base.parts,
                Soprano: bad_sop,
            },
            verses: bad_verses,
        };
        let report = validate_song_score(bad);
        assert.is_true(!report.is_valid);
        assert.is_true(
            !report.issues.some((i) -> { i.part == PartName.Soprano }),
        );
        assert.is_true(report.issues.some((i) -> { i.code == "ORPHAN_SYLLABLE" }))
    }

    test "own words must fit the notes of the voices that sing them" {
        let base = sample_valid_pickup_hymn();
        let verse = base.verses[0];
        let own = OwnWords {
            parts: [PartName.Bass],
            start_beat: 0.0,
            end_beat: 1.0,
            syllables: [SyllableAnchor { ...verse.syllables[0], start_beat: 0.0 }],
        };
        let with = (o: OwnWords) -> SongScore {
            SongScore { ...base, verses: [VerseLyrics { ...verse, own_words: [o] }] }
        };
        assert.is_true(validate_song_score(with(own)).is_valid);
        let off = OwnWords {
            ...own,
            syllables: [SyllableAnchor { ...verse.syllables[0], start_beat: 0.3 }],
        };
        assert.is_true(
            validate_song_score(with(off)).issues.some((i) -> { i.code == "ORPHAN_SYLLABLE" }),
        );
        let empty = OwnWords { ...own, end_beat: 0.0 };
        assert.is_true(
            validate_song_score(with(empty)).issues.some((i) -> { i.code == "OWN_WORDS_INVALID" }),
        );
    }

    test "a verse is checked against its own notes" {
        let base = sample_valid_pickup_hymn();
        let own = VerseMusic {
            verses: [1],
            parts: base.parts,
            accompaniment: null,
        };
        // The shared notes no longer fit verse 1, which has its own.
        let moved = VoiceParts {
            ...base.parts,
            Soprano: base.parts.Soprano.map((n) -> { NoteEvent { ...n, articulated: false } }),
        };
        let good = SongScore { ...base, parts: moved, verse_music: [own] };
        assert.is_true(validate_song_score(good).is_valid);
        let bad = SongScore { ...base, verse_music: [VerseMusic { ...own, parts: moved }] };
        assert.is_true(
            validate_song_score(bad).issues.some((i) -> { i.code == "ORPHAN_SYLLABLE" }),
        );
        let twice = SongScore { ...base, verse_music: [own, own] };
        assert.is_true(
            validate_song_score(twice).issues.some((i) -> { i.code == "VERSE_MUSIC_INVALID" }),
        );
    }

    test "anthem with intentional whole-measure rests remains valid" {
        let score = SongScore {
            slug: "anthem-rest-test",
            title: "Anthem Rest Test",
            tune_name: null,
            composer: "Anon",
            key_tonic_pc: 0,
            mode: "major",
            beats_per_measure: 4,
            beat_unit: 4,
            pickup_beats: 0.0,
            default_bpm: 84,
            total_beats: 8.0,
            is_strophic: false,
            lyrics_enabled: true,
            phrases: [
                Phrase {
                    index: 0,
                    start_beat: 0.0,
                    end_beat: 4.0,
                    section_name: "Intro",
                    caption: "Al-le-lu-ia",
                },
                Phrase {
                    index: 1,
                    start_beat: 4.0,
                    end_beat: 8.0,
                    section_name: "Tutti",
                    caption: "A-men",
                },
            ],
            parts: VoiceParts {
                Soprano: [
                    NoteEvent {
                        start_beat: 0.0,
                        duration_beat: 2.0,
                        midi: 67,
                        articulated: true,
                        phrase_index: 0,
                    },
                    NoteEvent {
                        start_beat: 2.0,
                        duration_beat: 2.0,
                        midi: 69,
                        articulated: true,
                        phrase_index: 0,
                    },
                    NoteEvent {
                        start_beat: 4.0,
                        duration_beat: 4.0,
                        midi: 72,
                        articulated: true,
                        phrase_index: 1,
                    },
                ],
                Alto: [
                    NoteEvent {
                        start_beat: 2.0,
                        duration_beat: 2.0,
                        midi: 64,
                        articulated: true,
                        phrase_index: 0,
                    },
                    NoteEvent {
                        start_beat: 4.0,
                        duration_beat: 4.0,
                        midi: 64,
                        articulated: true,
                        phrase_index: 1,
                    },
                ],
                Tenor: [
                    NoteEvent {
                        start_beat: 4.0,
                        duration_beat: 4.0,
                        midi: 60,
                        articulated: true,
                        phrase_index: 1,
                    },
                ],
                Bass: [
                    NoteEvent {
                        start_beat: 4.0,
                        duration_beat: 4.0,
                        midi: 48,
                        articulated: true,
                        phrase_index: 1,
                    },
                ],
            },
            verses: [],
        };
        let report = validate_song_score(score);
        assert.is_true(report.is_valid);
        assert.equal(report.error_count, 0);
        assert.is_true(report.warning_count >= 2)
    }

    test "ParseAndValidateSongScore parses fenced LLM JSON via SAP" {
        let raw_json = baml.json.stringify(sample_valid_pickup_hymn(), indent = 2);
        let fenced = `Here is the transcribed score:\n\`\`\`json\n${raw_json}\n\`\`\``;
        let parsed = ParseAndValidateSongScore(fenced);
        assert.equal(parsed.score.slug, "mini-pickup-hymn");
        assert.is_true(parsed.report.is_valid)
    }

    test "pickup alignment, phrase gap, and metadata bounds report exact error codes" {
        let base = sample_valid_pickup_hymn();
        let bad = SongScore {
            ...base,
            key_tonic_pc: 14,
            beat_unit: 3,
            default_bpm: 300,
            total_beats: 7.5,
            phrases: [
                Phrase {
                    index: 0,
                    start_beat: 0.0,
                    end_beat: 3.5,
                    section_name: null,
                    caption: null,
                },
                Phrase {
                    index: 1,
                    start_beat: 4.0,
                    end_beat: 7.5,
                    section_name: null,
                    caption: null,
                },
            ],
        };
        let report = validate_song_score(bad);
        assert.is_true(!report.is_valid);
        assert.is_true(
            report.issues.some((i) -> { i.code == "KEY_TONIC_OUT_OF_RANGE" }),
        );
        assert.is_true(
            report.issues.some((i) -> { i.code == "TIME_SIG_DENOMINATOR_INVALID" }),
        );
        assert.is_true(report.issues.some((i) -> { i.code == "BPM_OUT_OF_RANGE" }));
        assert.is_true(report.issues.some((i) -> { i.code == "PICKUP_ALIGNMENT" }));
        assert.is_true(
            report.issues.some((i) -> { i.code == "PHRASE_CONTINUITY_GAP" }),
        )
    }

    test "summarize_song reflects lyrics and counts accurately" {
        let summary = summarize_song(
            sample_valid_pickup_hymn(),
            r2_key = "songs/mini/v1.json",
            version = 2,
        );
        assert.is_true(summary.has_lyrics);
        assert.equal(summary.verse_count, 1);
        assert.equal(summary.phrase_count, 1);
        assert.equal(summary.r2_key, "songs/mini/v1.json");
        assert.equal(summary.version, 2)
    }
}

testset "recap and home" {
    test "octave_equivalent_cents_delta folds octaves cleanly" {
        // A4 = 440Hz = MIDI 69; A5 = 880Hz; A3 = 220Hz
        assert.approx_equal(octave_equivalent_cents_delta(440.0, 69), 0.0, 0.01);
        assert.approx_equal(octave_equivalent_cents_delta(880.0, 69), 0.0, 0.01);
        assert.approx_equal(octave_equivalent_cents_delta(220.0, 69), 0.0, 0.01);
        // +25 cents sharp an octave above A4
        let sharp_oct = 880.0 * (2.0).pow(25.0 / 1200.0);
        assert.approx_equal(octave_equivalent_cents_delta(sharp_oct, 69), 25.0, 0.05);
        // -15 cents flat an octave below A4
        let flat_oct = 220.0 * (2.0).pow(-15.0 / 1200.0);
        assert.approx_equal(octave_equivalent_cents_delta(flat_oct, 69), -15.0, 0.05)
    }

    test "compute_recap_from_samples applies 100ms onset grace, bleed gate, and selects weakest phrase" {
        let phrases = [
            Phrase {
                index: 0,
                start_beat: 0.0,
                end_beat: 4.0,
                section_name: "Verse",
                caption: null,
            },
            Phrase {
                index: 1,
                start_beat: 4.0,
                end_beat: 8.0,
                section_name: "Refrain",
                caption: null,
            },
        ];
        let off_hz = 440.0 * (2.0).pow(110.0 / 1200.0);
        let samples = [
            // Ignored: within 100ms onset grace
            PitchSample {
                beat: 0.05,
                midi_target: 69,
                detected_hz: off_hz,
                confidence: 0.95,
                phrase_index: 0,
                ms_since_note_onset: 40.0,
                is_bleed_uncertain: false,
            },
            // Ignored: bleed uncertain
            PitchSample {
                beat: 0.5,
                midi_target: 69,
                detected_hz: off_hz,
                confidence: 0.95,
                phrase_index: 0,
                ms_since_note_onset: 200.0,
                is_bleed_uncertain: true,
            },
            // Ignored: unvoiced null
            PitchSample {
                beat: 1.0,
                midi_target: 69,
                detected_hz: null,
                confidence: 0.1,
                phrase_index: 0,
                ms_since_note_onset: 250.0,
                is_bleed_uncertain: false,
            },
            // Phrase 0 valid hits (100% in pocket, octave equivalent!)
            PitchSample {
                beat: 1.5,
                midi_target: 69,
                detected_hz: 440.0,
                confidence: 0.95,
                phrase_index: 0,
                ms_since_note_onset: 300.0,
                is_bleed_uncertain: false,
            },
            PitchSample {
                beat: 2.0,
                midi_target: 69,
                detected_hz: 220.0,
                confidence: 0.92,
                phrase_index: 0,
                ms_since_note_onset: 350.0,
                is_bleed_uncertain: false,
            },
            // Phrase 1: 1 hit + 1 miss = 50%
            PitchSample {
                beat: 4.5,
                midi_target: 69,
                detected_hz: 440.0,
                confidence: 0.91,
                phrase_index: 1,
                ms_since_note_onset: 200.0,
                is_bleed_uncertain: false,
            },
            PitchSample {
                beat: 5.5,
                midi_target: 69,
                detected_hz: off_hz,
                confidence: 0.91,
                phrase_index: 1,
                ms_since_note_onset: 250.0,
                is_bleed_uncertain: false,
            },
        ];

        let recap = compute_recap_from_samples(
            "veni-emmanuel",
            PartName.Tenor,
            samples,
            phrases,
            previous_best_pct = 60.0,
        );
        assert.approx_equal(recap.accuracy_pct, 75.0, 0.01);
        assert.approx_equal(recap.personal_best_delta ?? 0.0, 15.0, 0.01);
        assert.is_true(recap.is_new_personal_best);
        assert.equal(recap.weakest_phrase_idx, 1);
        assert.equal(recap.weakest_phrase_label, "Refrain (Phrase 2)");
        assert.equal(recap.summary_line, "75% (+15% personal best)")
    }

    test "aggregate_home_pulse formats canonical community pulse strip" {
        let pulse = aggregate_home_pulse("advent-2", "Advent 2", [
            PartPracticeCount {
                part: PartName.Tenor,
                count: 13,
            },
            PartPracticeCount {
                part: PartName.Soprano,
                count: 14,
            },
            PartPracticeCount {
                part: PartName.Bass,
                count: 8,
            },
            PartPracticeCount {
                part: PartName.Alto,
                count: 12,
            },
        ]);
        assert.equal(pulse.total_parts_rehearsed, 47);
        assert.equal(
            pulse.display_text,
            "47 parts rehearsed for Advent 2 · Soprano 14 · Alto 12 · Tenor 13 · Bass 8",
        )
    }

    test "search_songs ranks exact and tune matches before partial matches" {
        let songs = [
            SongSummary {
                slug: "all-people-that-on-earth",
                title: "All People That on Earth Do Dwell",
                tune_name: "OLD HUNDREDTH",
                composer: "Louis Bourgeois",
                key_tonic_pc: 7,
                mode: "major",
                default_bpm: 96,
                is_strophic: true,
                has_lyrics: true,
                verse_count: 4,
                phrase_count: 4,
                r2_key: null,
                version: 1,
            },
            SongSummary {
                slug: "o-come-o-come-emmanuel",
                title: "O Come, O Come, Emmanuel",
                tune_name: "VENI EMMANUEL",
                composer: "15th c. French",
                key_tonic_pc: 4,
                mode: "minor",
                default_bpm: 92,
                is_strophic: true,
                has_lyrics: true,
                verse_count: 4,
                phrase_count: 6,
                r2_key: null,
                version: 1,
                services: "Trinity 17 / Michaelmas · Advent 3",
            },
        ];
        let by_service = search_songs(songs, "trinity 17");
        assert.equal(by_service.length(), 1);
        assert.equal(by_service[0].slug, "o-come-o-come-emmanuel");
        assert.equal(search_songs(songs, "trinity 18").length(), 0);
        let ranked = search_songs(songs, "veni");
        assert.equal(ranked.length(), 1);
        assert.equal(ranked[0].slug, "o-come-o-come-emmanuel");
        assert.equal(search_songs(songs, "   ").length(), 2)
    }

    test "compute_recap handles mic-off runs and below-best runs" {
        let phrases = [
            Phrase {
                index: 0,
                start_beat: 0.0,
                end_beat: 4.0,
                section_name: null,
                caption: null,
            },
        ];
        let mic_off = PracticeRunInput {
            song_slug: "mini-pickup-hymn",
            part: PartName.Soprano,
            mic_enabled: false,
            accuracy_pct: null,
            phrase_scores: [],
            weakest_phrase_idx: null,
            tempo_scale: 1.0,
            completed_at: null,
        };
        let off_recap = compute_recap(mic_off, phrases, previous_best_pct = 88.0);
        assert.equal(off_recap.summary_line, "Completed");
        assert.is_true(!off_recap.is_new_personal_best);

        let below_run = PracticeRunInput {
            song_slug: "mini-pickup-hymn",
            part: PartName.Soprano,
            mic_enabled: true,
            accuracy_pct: null,
            phrase_scores: [
                PhraseScore {
                    phrase_index: 0,
                    section_name: null,
                    accuracy_pct: 78.0,
                    voiced_frames: 50,
                    in_pocket_frames: 39,
                    mean_abs_cents: 26.0,
                },
            ],
            weakest_phrase_idx: null,
            tempo_scale: 1.0,
            completed_at: null,
        };
        let below_recap = compute_recap(below_run, phrases, previous_best_pct = 82.0);
        assert.equal(below_recap.summary_line, "78% (-4% vs best)");
        assert.is_true(!below_recap.is_new_personal_best)
    }
}

testset "ingest offline spec" {
    test "ExtractHymnPage spec renders prompt and parses offline reply" {
        let img = baml.media.Image.from_base64("AAAA", "image/png");
        let spec = ExtractHymnPage@spec(img, 1, service_hint = "Advent 2");
        assert.contains(spec.prompt().to_string(), "Advent 2");
        let parsed = spec.parse(baml.json.stringify(sample_valid_pickup_hymn()));
        assert.equal(parsed.slug, "mini-pickup-hymn")
    }

    test "RepairHymnScore spec embeds report issues and parses fixed output" {
        let img = baml.media.Image.from_base64("AAAA", "image/png");
        let score = sample_valid_pickup_hymn();
        let report = validate_song_score(score);
        let raw = baml.json.stringify(score);
        let spec = RepairHymnScore@spec(img, raw, report);
        assert.contains(spec.prompt().to_string(), "mini-pickup-hymn");
        let parsed = spec.parse(raw);
        assert.equal(parsed.slug, "mini-pickup-hymn")
    }
}
