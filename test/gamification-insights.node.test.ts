import { describe, expect, it } from "bun:test";
import {
  type NoteEvent,
  PartName,
  type Phrase,
  type PitchSample,
  type SongScore,
} from "../src/shared/baml.js";
import { midiToHz, type ScaffoldMode } from "../src/shared/player-contracts.js";
import {
  computeCoachTip,
  computeEarnedTier,
  computeGoldenPhraseIndices,
  computeLongestStreakSec,
  computeRunCoverage,
  computeRunInsights,
  getMasteryTierLabel,
  MASTERY_TIER_LABELS,
  MASTERY_TIER_META,
  pickNextStep,
  type RunContext,
} from "./reference/state/insights.js";
import {
  bestKey,
  ClientSession,
  computeLocalRecap,
  type FetchLike,
  scoreSamplesLocally,
} from "./reference/state/session.js";

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

/**
 * Builds a clean 4-phrase SATB test score (4 beats per phrase, 4 quarter notes per phrase, 120 BPM).
 * Soprano max MIDI is 74 (high threshold = 70), with lower notes at 62-67 and high notes at 72-74.
 */
function buildTestScore(): SongScore {
  const phrases: Phrase[] = [
    { index: 0, start_beat: 0, end_beat: 4, section_name: "Verse" },
    { index: 1, start_beat: 4, end_beat: 8, section_name: "Verse" },
    { index: 2, start_beat: 8, end_beat: 12, section_name: "Chorus" },
    { index: 3, start_beat: 12, end_beat: 16, section_name: "Chorus" },
  ];

  const sopranoMidis = [
    64,
    65,
    67,
    65, // Phrase 0 (low/mid)
    62,
    64,
    65,
    67, // Phrase 1 (low/mid)
    72,
    74,
    72,
    71, // Phrase 2 (high >= 70)
    74,
    72,
    67,
    64, // Phrase 3 (mixed high + mid)
  ];

  const sopranoNotes: NoteEvent[] = sopranoMidis.map((midi, i) => ({
    start_beat: i,
    duration_beat: 1,
    midi,
    articulated: true,
    phrase_index: Math.floor(i / 4),
  }));

  return {
    slug: "test-hymn",
    title: "Test Hymn",
    key_tonic_pc: 0,
    mode: "major",
    beats_per_measure: 4,
    beat_unit: 4,
    pickup_beats: 0,
    default_bpm: 120,
    total_beats: 16,
    is_strophic: false,
    lyrics_enabled: false,
    phrases,
    parts: {
      Soprano: sopranoNotes,
      Alto: sopranoNotes.map((n) => ({ ...n, midi: n.midi - 5 })),
      Tenor: sopranoNotes.map((n) => ({ ...n, midi: n.midi - 12 })),
      Bass: sopranoNotes.map((n) => ({ ...n, midi: n.midi - 19 })),
    },
    verses: [],
  };
}

interface SampleGenOptions {
  samplesPerNote?: number;
  centsForNote?: (note: NoteEvent, noteIndex: number, sampleIdx: number) => number | null;
  includeOnsetGrace?: boolean;
  bleedForNote?: (note: NoteEvent, noteIndex: number, sampleIdx: number) => boolean;
  phraseFilter?: (phraseIndex: number) => boolean;
}

/**
 * Generates realistic tracker-like samples across a score's notes.
 * Returning `null` from `centsForNote` emits a silent (`detected_hz: null`) frame,
 * matching WorkletPitchTracker.maybeRecordSample behavior during active target notes.
 */
function generateSamplesForPart(
  score: SongScore,
  part: PartName,
  options: SampleGenOptions = {},
): PitchSample[] {
  const notes = score.parts[part];
  const samplesPerNote = options.samplesPerNote ?? 10;
  const includeOnsetGrace = options.includeOnsetGrace ?? false;
  const samples: PitchSample[] = [];

  for (let noteIndex = 0; noteIndex < notes.length; noteIndex++) {
    const note = notes[noteIndex];
    if (!note) continue;
    if (options.phraseFilter && !options.phraseFilter(note.phrase_index)) continue;

    if (includeOnsetGrace) {
      samples.push({
        beat: note.start_beat + 0.04,
        midi_target: note.midi,
        detected_hz: null,
        confidence: 0,
        phrase_index: note.phrase_index,
        ms_since_note_onset: 40,
        is_bleed_uncertain: false,
      });
    }

    for (let k = 0; k < samplesPerNote; k++) {
      const frac = 0.2 + (0.75 * k) / Math.max(1, samplesPerNote - 1);
      const beat = note.start_beat + note.duration_beat * frac;
      const cents = options.centsForNote ? options.centsForNote(note, noteIndex, k) : 5;
      const isBleed = options.bleedForNote ? options.bleedForNote(note, noteIndex, k) : false;

      samples.push({
        beat,
        midi_target: note.midi,
        detected_hz: cents === null ? null : midiToHz(note.midi + cents / 100),
        confidence: cents === null ? 0 : 0.94,
        phrase_index: note.phrase_index,
        ms_since_note_onset: 150 + k * 25,
        is_bleed_uncertain: isBleed,
      });
    }
  }

  return samples;
}

describe("Coverage gating (no cheesing 100% by staying silent)", () => {
  const score = buildTestScore();

  it("blocks medals, true PB, and Gold Phrases when singer stays silent for 85% of the song", () => {
    // Only sing 2 of 16 notes (12.5%) perfectly in tune; rest are silent detected_hz: null frames
    const samples = generateSamplesForPart(score, PartName.Soprano, {
      samplesPerNote: 10,
      centsForNote: (_note, noteIdx) => (noteIdx < 2 ? 4 : null),
    });
    const phraseScores = scoreSamplesLocally(samples, score.phrases);
    const localRecap = computeLocalRecap(
      {
        song_slug: score.slug,
        part: PartName.Soprano,
        mic_enabled: true,
        accuracy_pct: null,
        phrase_scores: phraseScores,
        weakest_phrase_idx: null,
        tempo_scale: 1,
      },
      score.phrases,
      80,
    );

    expect(localRecap.accuracy_pct).toBe(100);

    const insights = computeRunInsights({
      score,
      part: PartName.Soprano,
      samples,
      phraseScores,
      accuracyPct: localRecap.accuracy_pct,
      micEnabled: true,
      previousBestPct: 80,
      previousMastery: null,
      context: { scaffoldMode: "off", tempoScale: 1, isLoop: false },
    });

    expect(insights.coverageRatio).toBeLessThan(0.2);
    expect(insights.meetsCoverage).toBe(false);
    expect(insights.earnedTier).toBe(0);
    expect(insights.isTruePersonalBest).toBe(false);
    expect(insights.goldenPhraseIndices).toEqual([]);
    expect(insights.nextStep.kind).toBe("sing-again");
    expect(insights.nextStep.sublabel).toContain("Sing more");
  });

  it("catches scrubbing/skipping cheese when only 1 phrase has samples (no silent frames)", () => {
    const samples = generateSamplesForPart(score, PartName.Soprano, {
      samplesPerNote: 10,
      phraseFilter: (p) => p === 0,
      centsForNote: () => 5,
    });
    const coverage = computeRunCoverage(samples, score, PartName.Soprano);
    expect(coverage.coverageRatio).toBe(0.25);
    expect(coverage.meetsCoverage).toBe(false);
    expect(coverage.byPhrase[0]).toBe(1);
    expect(coverage.byPhrase[1]).toBe(0);
  });

  it("excludes speaker bleed frames from voiced coverage while ignoring onset grace in denominator", () => {
    // 75% bleed-uncertain frames -> only 25% genuine voiced coverage
    const bleedSamples = generateSamplesForPart(score, PartName.Soprano, {
      samplesPerNote: 12,
      centsForNote: () => 5,
      bleedForNote: (_n, _ni, k) => k >= 3,
    });
    const bleedCov = computeRunCoverage(bleedSamples, score, PartName.Soprano);
    expect(bleedCov.coverageRatio).toBe(0.25);
    expect(bleedCov.meetsCoverage).toBe(false);

    // Full singing with onset-grace silent frames at start of every note -> still 100% coverage
    const cleanWithGrace = generateSamplesForPart(score, PartName.Soprano, {
      samplesPerNote: 8,
      includeOnsetGrace: true,
      centsForNote: () => 5,
    });
    const graceCov = computeRunCoverage(cleanWithGrace, score, PartName.Soprano);
    expect(graceCov.coverageRatio).toBe(1);
    expect(graceCov.meetsCoverage).toBe(true);
  });
});

describe("First-run vs True Personal Best", () => {
  const score = buildTestScore();

  it("marks first run as NOT a personal best with clean summary line", () => {
    const phraseScores = [
      {
        phrase_index: 0,
        section_name: "Verse",
        accuracy_pct: 84,
        voiced_frames: 50,
        in_pocket_frames: 42,
        mean_abs_cents: 14,
      },
    ];
    const recap = computeLocalRecap(
      {
        song_slug: score.slug,
        part: PartName.Soprano,
        mic_enabled: true,
        accuracy_pct: null,
        phrase_scores: phraseScores,
        weakest_phrase_idx: null,
        tempo_scale: 1,
      },
      score.phrases,
      null,
    );

    expect(recap.accuracy_pct).toBe(84);
    expect(recap.is_new_personal_best).toBe(false);
    expect(recap.previous_best_pct).toBeNull();
    expect(recap.personal_best_delta).toBeNull();
    expect(recap.summary_line).toBe("84% · First run");
  });

  it("fires true personal best only when beating an existing personal best", () => {
    const phraseScores = [
      {
        phrase_index: 0,
        section_name: "Verse",
        accuracy_pct: 90,
        voiced_frames: 50,
        in_pocket_frames: 45,
        mean_abs_cents: 10,
      },
    ];

    const beatRecap = computeLocalRecap(
      {
        song_slug: score.slug,
        part: PartName.Soprano,
        mic_enabled: true,
        accuracy_pct: null,
        phrase_scores: phraseScores,
        weakest_phrase_idx: null,
        tempo_scale: 1,
      },
      score.phrases,
      84,
    );
    expect(beatRecap.is_new_personal_best).toBe(true);
    expect(beatRecap.personal_best_delta).toBe(6);
    expect(beatRecap.summary_line).toBe("90% (+6% personal best)");

    const tieRecap = computeLocalRecap(
      {
        song_slug: score.slug,
        part: PartName.Soprano,
        mic_enabled: true,
        accuracy_pct: null,
        phrase_scores: phraseScores,
        weakest_phrase_idx: null,
        tempo_scale: 1,
      },
      score.phrases,
      90,
    );
    expect(tieRecap.is_new_personal_best).toBe(false);
    expect(tieRecap.summary_line).toBe("90% (matched personal best)");

    const lowerRecap = computeLocalRecap(
      {
        song_slug: score.slug,
        part: PartName.Soprano,
        mic_enabled: true,
        accuracy_pct: null,
        phrase_scores: phraseScores,
        weakest_phrase_idx: null,
        tempo_scale: 1,
      },
      score.phrases,
      95,
    );
    expect(lowerRecap.is_new_personal_best).toBe(false);
    expect(lowerRecap.summary_line).toBe("90% (-5% vs best)");
  });
});

describe("Mastery tiers (0..4) and plain-English labels", () => {
  const solidPhrases = [
    {
      phrase_index: 0,
      accuracy_pct: 92,
      voiced_frames: 20,
      in_pocket_frames: 18,
      mean_abs_cents: 8,
    },
    {
      phrase_index: 1,
      accuracy_pct: 88,
      voiced_frames: 20,
      in_pocket_frames: 18,
      mean_abs_cents: 11,
    },
    {
      phrase_index: 2,
      accuracy_pct: 95,
      voiced_frames: 20,
      in_pocket_frames: 19,
      mean_abs_cents: 6,
    },
    {
      phrase_index: 3,
      accuracy_pct: 90,
      voiced_frames: 20,
      in_pocket_frames: 18,
      mean_abs_cents: 9,
    },
  ];

  it("uses plain gamer labels with zero arcane jargon", () => {
    expect(MASTERY_TIER_LABELS).toEqual({
      0: "Unplayed",
      1: "Played",
      2: "Silver",
      3: "Gold",
      4: "Mastered",
    });
    expect(getMasteryTierLabel(3)).toBe("Gold");
    expect(MASTERY_TIER_META[3].subtitle).toBe("Sunday Ready");
  });

  it("computes Tier 0, 1, 2, 3, and 4 accurately across scaffold, tempo, loop, and phrase gates", () => {
    // Tier 0: mic off or insufficient coverage
    expect(
      computeEarnedTier({
        micEnabled: false,
        accuracyPct: 95,
        meetsCoverage: true,
        phraseScores: solidPhrases,
        context: { scaffoldMode: "off", tempoScale: 1, isLoop: false },
      }),
    ).toBe(0);
    expect(
      computeEarnedTier({
        micEnabled: true,
        accuracyPct: 95,
        meetsCoverage: false,
        phraseScores: solidPhrases,
        context: { scaffoldMode: "off", tempoScale: 1, isLoop: false },
      }),
    ).toBe(0);

    // Tier 1: Played (< 70%, >= 50% coverage)
    expect(
      computeEarnedTier({
        micEnabled: true,
        accuracyPct: 62,
        meetsCoverage: true,
        phraseScores: solidPhrases,
        context: { scaffoldMode: "solo", tempoScale: 0.75, isLoop: true },
      }),
    ).toBe(1);

    // Tier 2: Silver (>= 70% on any scaffold/speed)
    expect(
      computeEarnedTier({
        micEnabled: true,
        accuracyPct: 74,
        meetsCoverage: true,
        phraseScores: solidPhrases,
        context: { scaffoldMode: "solo", tempoScale: 0.8, isLoop: false },
      }),
    ).toBe(2);

    // Caps at Silver when scaffold is lead, tempo < 0.9, or isLoop is true
    expect(
      computeEarnedTier({
        micEnabled: true,
        accuracyPct: 95,
        meetsCoverage: true,
        phraseScores: solidPhrases,
        context: { scaffoldMode: "lead", tempoScale: 1, isLoop: false },
      }),
    ).toBe(2);
    expect(
      computeEarnedTier({
        micEnabled: true,
        accuracyPct: 95,
        meetsCoverage: true,
        phraseScores: solidPhrases,
        context: { scaffoldMode: "off", tempoScale: 0.85, isLoop: false },
      }),
    ).toBe(2);
    expect(
      computeEarnedTier({
        micEnabled: true,
        accuracyPct: 95,
        meetsCoverage: true,
        phraseScores: solidPhrases,
        context: { scaffoldMode: "off", tempoScale: 1, isLoop: true },
      }),
    ).toBe(2);

    // Tier 3: Gold (Sunday Ready) — >= 80%, tempo >= 0.9, blend or off, full run
    expect(
      computeEarnedTier({
        micEnabled: true,
        accuracyPct: 84,
        meetsCoverage: true,
        phraseScores: solidPhrases,
        context: { scaffoldMode: "blend", tempoScale: 0.9, isLoop: false },
      }),
    ).toBe(3);

    // Caps at Gold when Acapella 92% has one voiced phrase below 75%
    const oneWeakPhrase = [
      {
        phrase_index: 0,
        accuracy_pct: 98,
        voiced_frames: 40,
        in_pocket_frames: 39,
        mean_abs_cents: 5,
      },
      {
        phrase_index: 1,
        accuracy_pct: 70,
        voiced_frames: 10,
        in_pocket_frames: 7,
        mean_abs_cents: 30,
      },
    ];
    expect(
      computeEarnedTier({
        micEnabled: true,
        accuracyPct: 92,
        meetsCoverage: true,
        phraseScores: oneWeakPhrase,
        context: { scaffoldMode: "off", tempoScale: 1, isLoop: false },
      }),
    ).toBe(3);

    // Tier 4: Mastered — >= 90%, tempo >= 0.99, Acapella ("off"), every voiced phrase >= 75%, full run
    expect(
      computeEarnedTier({
        micEnabled: true,
        accuracyPct: 91,
        meetsCoverage: true,
        phraseScores: solidPhrases,
        context: { scaffoldMode: "off", tempoScale: 0.99, isLoop: false },
      }),
    ).toBe(4);

    // Rest phrase (0 voiced frames) does not block Mastered
    const withRestPhrase = [
      ...solidPhrases.slice(0, 3),
      {
        phrase_index: 3,
        accuracy_pct: 0,
        voiced_frames: 0,
        in_pocket_frames: 0,
        mean_abs_cents: 0,
      },
    ];
    expect(
      computeEarnedTier({
        micEnabled: true,
        accuracyPct: 92,
        meetsCoverage: true,
        phraseScores: withRestPhrase,
        context: { scaffoldMode: "off", tempoScale: 1, isLoop: false },
      }),
    ).toBe(4);
  });
});

describe("Golden Phrases", () => {
  it("gates Gold Phrases on >= 85% accuracy, >= 70% phrase coverage, and >= 8 voiced frames", () => {
    const phraseScores = [
      // Qualifies: 90%, 0.85 coverage, 12 frames
      {
        phrase_index: 0,
        accuracy_pct: 90,
        voiced_frames: 12,
        in_pocket_frames: 11,
        mean_abs_cents: 8,
      },
      // Fails accuracy (84%)
      {
        phrase_index: 1,
        accuracy_pct: 84,
        voiced_frames: 20,
        in_pocket_frames: 17,
        mean_abs_cents: 15,
      },
      // Fails coverage (0.65)
      {
        phrase_index: 2,
        accuracy_pct: 95,
        voiced_frames: 20,
        in_pocket_frames: 19,
        mean_abs_cents: 5,
      },
      // Fails minimum voiced frames (7 < 8)
      {
        phrase_index: 3,
        accuracy_pct: 100,
        voiced_frames: 7,
        in_pocket_frames: 7,
        mean_abs_cents: 4,
      },
    ];

    const golden = computeGoldenPhraseIndices(phraseScores, {
      0: 0.85,
      1: 1.0,
      2: 0.65,
      3: 1.0,
    });

    expect(golden).toEqual([0]);
  });
});

describe("Coach tips and longest in-tune streak", () => {
  const score = buildTestScore();

  it("detects flat and sharp bias specifically on high notes (midi >= partMaxMidi - 4)", () => {
    // High notes (midi >= 70) are -14¢ flat; rest are -1¢ (in tune)
    const flatHighSamples = generateSamplesForPart(score, PartName.Soprano, {
      samplesPerNote: 8,
      centsForNote: (note) => (note.midi >= 70 ? -14 : -1),
    });
    expect(computeCoachTip(flatHighSamples, score, PartName.Soprano, 4.5)).toBe(
      "You tend to sing ~14¢ flat on high notes",
    );

    // High notes are +16¢ sharp; rest are +2¢
    const sharpHighSamples = generateSamplesForPart(score, PartName.Soprano, {
      samplesPerNote: 8,
      centsForNote: (note) => (note.midi >= 70 ? 16 : 2),
    });
    expect(computeCoachTip(sharpHighSamples, score, PartName.Soprano, 4.5)).toBe(
      "You tend to sing ~16¢ sharp on high notes",
    );
  });

  it("reports overall signed bias when bias is uniform across high and low notes (min 60 voiced frames)", () => {
    const overallFlatSamples = generateSamplesForPart(score, PartName.Soprano, {
      samplesPerNote: 6, // 16 * 6 = 96 voiced frames >= 60
      centsForNote: () => -12,
    });
    expect(computeCoachTip(overallFlatSamples, score, PartName.Soprano, 5.0)).toBe(
      "You tend to sing ~12¢ flat overall",
    );

    const overallSharpSamples = generateSamplesForPart(score, PartName.Soprano, {
      samplesPerNote: 6,
      centsForNote: () => 13,
    });
    expect(computeCoachTip(overallSharpSamples, score, PartName.Soprano, 5.0)).toBe(
      "You tend to sing ~13¢ sharp overall",
    );
  });

  it("bridges onset grace frames for longest in-tune streak and falls back to streak tip when pitch is centered", () => {
    // 16 beats at 120 BPM = 8.0 seconds; silent breath on note 12 breaks streak at ~6s
    const samples = generateSamplesForPart(score, PartName.Soprano, {
      samplesPerNote: 8,
      includeOnsetGrace: true,
      centsForNote: (_note, noteIdx) => (noteIdx === 12 ? null : 3),
    });

    const streakSec = computeLongestStreakSec(samples, score.default_bpm, 1);
    expect(streakSec).toBeGreaterThanOrEqual(5.5);
    expect(streakSec).toBeLessThanOrEqual(6.2);

    const tip = computeCoachTip(samples, score, PartName.Soprano, streakSec);
    expect(tip).toBe(`Longest in-tune streak: ${streakSec.toFixed(1)}s`);
  });

  it("returns null when no bias and streak is under 3.0s", () => {
    const shortCleanSamples = generateSamplesForPart(score, PartName.Soprano, {
      samplesPerNote: 4,
      phraseFilter: (p) => p === 0, // 4 beats at 120 BPM = 2.0s < 3.0s
      centsForNote: () => 2,
    });
    const streakSec = computeLongestStreakSec(shortCleanSamples, score.default_bpm, 1);
    expect(streakSec).toBeLessThan(3);
    expect(computeCoachTip(shortCleanSamples, score, PartName.Soprano, streakSec)).toBeNull();
  });
});

describe("Smart Next-Step rules (pickNextStep)", () => {
  const strongPhrases = [
    {
      phrase_index: 0,
      accuracy_pct: 90,
      voiced_frames: 20,
      in_pocket_frames: 18,
      mean_abs_cents: 8,
    },
    {
      phrase_index: 1,
      accuracy_pct: 86,
      voiced_frames: 20,
      in_pocket_frames: 17,
      mean_abs_cents: 10,
    },
  ];

  it("suggests practicing weakest phrase < 60% and eases tempo/scaffold when needed", () => {
    const weakPhrases = [
      {
        phrase_index: 0,
        accuracy_pct: 88,
        voiced_frames: 20,
        in_pocket_frames: 18,
        mean_abs_cents: 9,
      },
      {
        phrase_index: 1,
        accuracy_pct: 45,
        voiced_frames: 20,
        in_pocket_frames: 9,
        mean_abs_cents: 55,
      },
    ];

    const easedBoth = pickNextStep({
      accuracyPct: 66.5,
      meetsCoverage: true,
      earnedTier: 1,
      phraseScores: weakPhrases,
      context: { scaffoldMode: "off", tempoScale: 1, isLoop: false },
    });
    expect(easedBoth.kind).toBe("practice-phrase");
    expect(easedBoth.label).toBe("Practice Phrase 2");
    expect(easedBoth.phraseIndex).toBe(1);
    expect(easedBoth.nextTempo).toBe(0.85);
    expect(easedBoth.nextScaffold).toBe("lead");
    expect(easedBoth.sublabel).toBeTruthy();

    const noEasingNeeded = pickNextStep({
      accuracyPct: 66.5,
      meetsCoverage: true,
      earnedTier: 1,
      phraseScores: weakPhrases,
      context: { scaffoldMode: "lead", tempoScale: 0.85, isLoop: false },
    });
    expect(noEasingNeeded.kind).toBe("practice-phrase");
    expect(noEasingNeeded.nextTempo).toBeUndefined();
    expect(noEasingNeeded.nextScaffold).toBeUndefined();
  });

  it("steps up solo -> lead -> blend -> full speed -> next Sunday song -> Acapella -> Sing Again", () => {
    const soloStep = pickNextStep({
      accuracyPct: 85,
      meetsCoverage: true,
      earnedTier: 2,
      phraseScores: strongPhrases,
      context: { scaffoldMode: "solo", tempoScale: 1, isLoop: false },
    });
    expect(soloStep).toMatchObject({
      kind: "step-up-scaffold",
      label: "Try Lead Mode",
      nextScaffold: "lead",
    });

    const leadStep = pickNextStep({
      accuracyPct: 85,
      meetsCoverage: true,
      earnedTier: 2,
      phraseScores: strongPhrases,
      context: { scaffoldMode: "lead", tempoScale: 1, isLoop: false },
    });
    expect(leadStep).toMatchObject({
      kind: "step-up-scaffold",
      label: "Try Blend Mode",
      nextScaffold: "blend",
    });

    const tempoStep = pickNextStep({
      accuracyPct: 85,
      meetsCoverage: true,
      earnedTier: 2,
      phraseScores: strongPhrases,
      context: { scaffoldMode: "blend", tempoScale: 0.85, isLoop: false },
    });
    expect(tempoStep).toMatchObject({
      kind: "step-up-tempo",
      label: "Try Full Speed",
      nextTempo: 1,
    });

    const nextSongStep = pickNextStep({
      accuracyPct: 88,
      meetsCoverage: true,
      earnedTier: 3,
      phraseScores: strongPhrases,
      context: {
        scaffoldMode: "blend",
        tempoScale: 1,
        isLoop: false,
        nextSundaySong: { song_slug: "joy-to-the-world", title: "Joy to the World" },
      },
    });
    expect(nextSongStep).toMatchObject({
      kind: "next-song",
      label: "Next Sunday Song",
      sublabel: "Joy to the World",
      nextSongSlug: "joy-to-the-world",
    });

    const acapellaStep = pickNextStep({
      accuracyPct: 88,
      meetsCoverage: true,
      earnedTier: 3,
      phraseScores: strongPhrases,
      context: {
        scaffoldMode: "blend",
        tempoScale: 1,
        isLoop: false,
        nextSundaySong: null,
      },
    });
    expect(acapellaStep).toMatchObject({
      kind: "step-up-scaffold",
      label: "Try Acapella",
      nextScaffold: "off",
    });

    const singAgainStep = pickNextStep({
      accuracyPct: 75,
      meetsCoverage: true,
      earnedTier: 2,
      phraseScores: strongPhrases,
      context: { scaffoldMode: "blend", tempoScale: 1, isLoop: false },
    });
    expect(singAgainStep).toMatchObject({
      kind: "sing-again",
      label: "Sing Again",
    });
  });
});

describe("ClientSession mastery persistence and /api/runs resilience", () => {
  const score = buildTestScore();

  it("persists monotonic mastery upgrades to choir_dio_mastery_v1 and keeps personalBests consistent", () => {
    const storage = createMemoryStorage();
    const offlineFetch: FetchLike = async () => {
      throw new Error("offline");
    };

    const session1 = new ClientSession({ storage, fetchFn: offlineFetch });
    expect(session1.getMastery(score.slug, PartName.Soprano)).toBeNull();

    // Run 1: Blend @ 1.0x, 86% accuracy, full coverage -> Gold (tier 3)
    const run1Samples = generateSamplesForPart(score, PartName.Soprano, {
      samplesPerNote: 10,
      centsForNote: (_n, _ni, k) => (k === 0 ? 70 : 5), // 90% in-pocket
    });
    const run1Scores = scoreSamplesLocally(run1Samples, score.phrases);
    const ctx1: RunContext = { scaffoldMode: "blend", tempoScale: 1, isLoop: false };
    const insights1 = computeRunInsights({
      score,
      part: PartName.Soprano,
      samples: run1Samples,
      phraseScores: run1Scores,
      accuracyPct: 90,
      micEnabled: true,
      previousBestPct: null,
      previousMastery: session1.getMastery(score.slug, PartName.Soprano),
      context: ctx1,
    });

    expect(insights1.isFirstRun).toBe(true);
    expect(insights1.isTruePersonalBest).toBe(false);
    expect(insights1.earnedTier).toBe(3);
    expect(insights1.tierUp).toBe(true);
    expect(insights1.goldenPhraseIndices).toEqual([0, 1, 2, 3]);

    const m1 = session1.recordRunMastery(score.slug, PartName.Soprano, insights1, ctx1);
    expect(m1.tier).toBe(3);
    expect(m1.bestPct).toBe(90);
    expect(m1.bestByRung).toEqual({ blend: 90 });
    expect(m1.bestGoldPhrases).toBe(4);
    expect(m1.runs).toBe(1);
    expect(session1.getPersonalBest(score.slug, PartName.Soprano)).toBe(90);

    // Run 2: Slower (0.8x) lower-accuracy run on "lead" -> does NOT regress tier/bestPct or write bestByRung
    const ctx2: RunContext = { scaffoldMode: "lead", tempoScale: 0.8, isLoop: false };
    const insights2 = computeRunInsights({
      score,
      part: PartName.Soprano,
      samples: run1Samples,
      phraseScores: run1Scores.map((ps) => ({ ...ps, accuracy_pct: 72 })),
      accuracyPct: 72,
      micEnabled: true,
      previousBestPct: session1.getPersonalBest(score.slug, PartName.Soprano),
      previousMastery: session1.getMastery(score.slug, PartName.Soprano),
      context: ctx2,
    });
    expect(insights2.isFirstRun).toBe(false);
    expect(insights2.earnedTier).toBe(2);
    expect(insights2.tierUp).toBe(false);

    const m2 = session1.recordRunMastery(score.slug, PartName.Soprano, insights2, ctx2);
    expect(m2.tier).toBe(3);
    expect(m2.bestPct).toBe(90);
    expect(m2.bestByRung).toEqual({ blend: 90 });
    expect(m2.runs).toBe(2);

    // Run 3: Low-coverage 100% cheese run -> does NOT overwrite bestPct or bestByRung
    const cheeseSamples = generateSamplesForPart(score, PartName.Soprano, {
      samplesPerNote: 10,
      centsForNote: (_n, ni) => (ni === 0 ? 2 : null),
    });
    const cheeseScores = scoreSamplesLocally(cheeseSamples, score.phrases);
    const ctx3: RunContext = { scaffoldMode: "off", tempoScale: 1, isLoop: false };
    const insights3 = computeRunInsights({
      score,
      part: PartName.Soprano,
      samples: cheeseSamples,
      phraseScores: cheeseScores,
      accuracyPct: 100,
      micEnabled: true,
      previousBestPct: session1.getPersonalBest(score.slug, PartName.Soprano),
      previousMastery: session1.getMastery(score.slug, PartName.Soprano),
      context: ctx3,
    });
    expect(insights3.meetsCoverage).toBe(false);
    const m3 = session1.recordRunMastery(score.slug, PartName.Soprano, insights3, ctx3);
    expect(m3.tier).toBe(3);
    expect(m3.bestPct).toBe(90);
    expect(m3.bestByRung.off).toBeUndefined();
    expect(m3.runs).toBe(3);

    // Run 4: Acapella @ 1.0x, 95% -> upgrades to Tier 4 Mastered and records off rung
    const run4Samples = generateSamplesForPart(score, PartName.Soprano, {
      samplesPerNote: 10,
      centsForNote: () => 4,
    });
    const run4Scores = scoreSamplesLocally(run4Samples, score.phrases);
    const ctx4: RunContext = { scaffoldMode: "off", tempoScale: 1, isLoop: false };
    const insights4 = computeRunInsights({
      score,
      part: PartName.Soprano,
      samples: run4Samples,
      phraseScores: run4Scores,
      accuracyPct: 95,
      micEnabled: true,
      previousBestPct: session1.getPersonalBest(score.slug, PartName.Soprano),
      previousMastery: session1.getMastery(score.slug, PartName.Soprano),
      context: ctx4,
    });
    expect(insights4.earnedTier).toBe(4);
    expect(insights4.tierUp).toBe(true);
    expect(insights4.isTruePersonalBest).toBe(true);
    session1.recordRunMastery(score.slug, PartName.Soprano, insights4, ctx4);

    // Verify localStorage key and reload into a fresh ClientSession
    const rawStored = storage.getItem("choir_dio_mastery_v1");
    expect(rawStored).toBeTruthy();

    const session2 = new ClientSession({ storage, fetchFn: offlineFetch });
    const restored = session2.getMastery(score.slug, PartName.Soprano);
    expect(restored).not.toBeNull();
    expect(restored?.tier).toBe(4);
    expect(restored?.bestPct).toBe(95);
    expect(restored?.bestByRung).toEqual({ blend: 90, off: 95 } satisfies Partial<
      Record<ScaffoldMode, number>
    >);
    expect(restored?.bestGoldPhrases).toBe(4);
    expect(restored?.runs).toBe(4);
    expect(session2.getPersonalBest(score.slug, PartName.Soprano)).toBe(95);
    expect(session2.getSnapshot().mastery[bestKey(score.slug, PartName.Soprano)]?.tier).toBe(4);
  });

  it("preserves client insights and first-run PB semantics when /api/runs returns serverResp.recap", async () => {
    const storage = createMemoryStorage();
    const mockFetch: FetchLike = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/runs") {
        return new Response(
          JSON.stringify({
            run_id: 42,
            completed_at: "2026-12-05T19:00:00Z",
            recap: {
              song_slug: score.slug,
              part: PartName.Soprano,
              mic_enabled: true,
              accuracy_pct: 84,
              previous_best_pct: null,
              personal_best_delta: null,
              // Legacy server response still marks first run as PB; client must normalize it.
              is_new_personal_best: true,
              phrase_scores: [],
              weakest_phrase_idx: 1,
              weakest_phrase_label: "Verse (Phrase 2)",
              total_voiced_frames: 160,
              summary_line: "84% (First recorded run)",
            },
          }),
          { status: 201 },
        );
      }
      return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
    };

    const session = new ClientSession({ storage, fetchFn: mockFetch });
    const samples = generateSamplesForPart(score, PartName.Soprano, {
      samplesPerNote: 10,
      centsForNote: () => 5,
    });
    const phraseScores = scoreSamplesLocally(samples, score.phrases);
    const ctx: RunContext = { scaffoldMode: "blend", tempoScale: 1, isLoop: false };
    const insights = computeRunInsights({
      score,
      part: PartName.Soprano,
      samples,
      phraseScores,
      accuracyPct: 84,
      micEnabled: true,
      previousBestPct: null,
      previousMastery: null,
      context: ctx,
    });

    session.recordRunMastery(score.slug, PartName.Soprano, insights, ctx);

    // Reset personalBests only to simulate first-run submitRun ordering (submitRun before recordRunMastery)
    const storage2 = createMemoryStorage();
    const session2 = new ClientSession({ storage: storage2, fetchFn: mockFetch });
    const recap = await session2.submitRun(
      {
        song_slug: score.slug,
        part: PartName.Soprano,
        mic_enabled: true,
        accuracy_pct: null,
        phrase_scores: phraseScores,
        weakest_phrase_idx: null,
        tempo_scale: 1,
      },
      score.phrases,
      "this-sunday",
      insights,
    );

    expect(recap.is_new_personal_best).toBe(false);
    expect(recap.summary_line).toBe("84% · First run");
    expect(recap.phrase_scores.length).toBe(score.phrases.length);
    expect(recap.insights).toEqual(insights);
    expect(session2.getPersonalBest(score.slug, PartName.Soprano)).toBe(84);

    // And existing mastery on session1 wasn't touched
    expect(session.getMastery(score.slug, PartName.Soprano)?.tier).toBe(3);
  });
});
