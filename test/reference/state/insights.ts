import {
  getPartNotes,
  type NoteEvent,
  type PartName,
  type PhraseScore,
  type PitchSample,
  type SongScore,
} from "../../../src/shared/baml.js";
import {
  CHORAL_POCKET_CENTS,
  effectiveMusicalBpm,
  ONSET_GRACE_MS,
  octaveEquivalentCents,
  type ScaffoldMode,
  scoreUnitsPerBeat,
} from "../../../src/shared/player-contracts.js";

export type MasteryTier = 0 | 1 | 2 | 3 | 4;

export interface MasteryTierMeta {
  tier: MasteryTier;
  label: string;
  subtitle?: string;
  stars: number;
}

export interface MasteryRecord {
  tier: MasteryTier;
  bestPct: number;
  bestByRung: Partial<Record<ScaffoldMode, number>>;
  bestGoldPhrases: number;
  runs: number;
  lastSungAt: string;
}

export interface RunContext {
  scaffoldMode: ScaffoldMode;
  tempoScale: number;
  isLoop: boolean;
  nextSundaySong?: { song_slug: string; title: string } | null;
}

export type NextStepKind =
  | "practice-phrase"
  | "step-up-scaffold"
  | "step-up-tempo"
  | "next-song"
  | "sing-again";

export interface NextStepSuggestion {
  kind: NextStepKind;
  label: string;
  sublabel?: string;
  phraseIndex?: number;
  nextScaffold?: ScaffoldMode;
  nextTempo?: number;
  nextSongSlug?: string;
}

export interface RunCoverageResult {
  coverageRatio: number;
  meetsCoverage: boolean;
  byPhrase: Record<number, number>;
}

export interface RunInsights {
  accuracyPct: number;
  coverageRatio: number;
  meetsCoverage: boolean;
  isFirstRun: boolean;
  isTruePersonalBest: boolean;
  previousTier: MasteryTier;
  earnedTier: MasteryTier;
  tierUp: boolean;
  goldenPhraseIndices: number[];
  longestStreakSec: number;
  coachTip: string | null;
  nextStep: NextStepSuggestion;
}

export interface ComputeRunInsightsInput {
  score: SongScore;
  part: PartName;
  samples: readonly PitchSample[];
  phraseScores: readonly PhraseScore[];
  accuracyPct: number;
  micEnabled: boolean;
  previousBestPct: number | null;
  previousMastery: MasteryRecord | null;
  context: RunContext;
}

export const MIN_RUN_COVERAGE = 0.5;
export const MIN_GOLD_PHRASE_ACCURACY = 85;
export const MIN_GOLD_PHRASE_COVERAGE = 0.7;
export const MIN_GOLD_PHRASE_VOICED_FRAMES = 8;
export const HIGH_NOTE_MIN_FRAMES = 20;
export const OVERALL_BIAS_MIN_FRAMES = 60;
export const BIAS_TIP_THRESHOLD_CENTS = 10;
export const HIGH_NOTE_BIAS_MARGIN_CENTS = 6;
export const STREAK_TIP_MIN_SEC = 3.0;

const MAX_STREAK_GAP_SEC = 0.5;
const NOTE_BEAT_EPS = 1e-3;

export const MASTERY_TIER_LABELS: Record<MasteryTier, string> = {
  0: "Unplayed",
  1: "Played",
  2: "Silver",
  3: "Gold",
  4: "Mastered",
};

export const MASTERY_TIER_META: Record<MasteryTier, MasteryTierMeta> = {
  0: { tier: 0, label: "Unplayed", stars: 0 },
  1: { tier: 1, label: "Played", stars: 1 },
  2: { tier: 2, label: "Silver", stars: 2 },
  3: { tier: 3, label: "Gold", subtitle: "Sunday Ready", stars: 3 },
  4: { tier: 4, label: "Mastered", subtitle: "Acapella", stars: 4 },
};

export function getMasteryTierLabel(tier: MasteryTier): string {
  return MASTERY_TIER_LABELS[tier];
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function roundTenths(value: number): number {
  return Math.round(value * 10) / 10;
}

function roundThousandths(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * Matches the exact validity filter used by scoreSamplesLocally in session.ts.
 */
export function isScoredVoicedSample(sample: PitchSample): boolean {
  return (
    sample.detected_hz != null &&
    sample.detected_hz >= 50 &&
    sample.detected_hz <= 1800 &&
    sample.confidence >= 0.5 &&
    !sample.is_bleed_uncertain &&
    sample.ms_since_note_onset >= ONSET_GRACE_MS
  );
}

function findMatchingNoteIndex(sortedNotes: readonly NoteEvent[], beat: number): number {
  let lo = 0;
  let hi = sortedNotes.length - 1;
  let candidate = -1;

  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const note = sortedNotes[mid];
    if (!note) break;
    if (note.start_beat - NOTE_BEAT_EPS <= beat) {
      candidate = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  for (let i = candidate; i >= 0 && i >= candidate - 2; i--) {
    const note = sortedNotes[i];
    if (!note) continue;
    const endBeat = note.start_beat + note.duration_beat;
    if (beat >= note.start_beat - NOTE_BEAT_EPS && beat < endBeat) {
      return i;
    }
  }

  if (candidate >= 0) {
    const note = sortedNotes[candidate];
    if (note) {
      const endBeat = note.start_beat + note.duration_beat;
      if (beat >= note.start_beat - NOTE_BEAT_EPS && beat <= endBeat + NOTE_BEAT_EPS) {
        return candidate;
      }
    }
  }

  return -1;
}

function computeNoteDurationCoverage(
  voicedSamples: readonly PitchSample[],
  notes: readonly NoteEvent[],
): number {
  const validNotes = notes.filter((n) => n.duration_beat > 0);
  if (validNotes.length === 0) return 0;

  const sortedNotes = [...validNotes].sort((a, b) => a.start_beat - b.start_beat);
  const covered = new Uint8Array(sortedNotes.length);

  for (const sample of voicedSamples) {
    const idx = findMatchingNoteIndex(sortedNotes, sample.beat);
    if (idx >= 0) {
      covered[idx] = 1;
    }
  }

  let totalBeats = 0;
  let coveredBeats = 0;
  for (let i = 0; i < sortedNotes.length; i++) {
    const note = sortedNotes[i];
    if (!note) continue;
    totalBeats += note.duration_beat;
    if (covered[i] === 1) {
      coveredBeats += note.duration_beat;
    }
  }

  return totalBeats > 0 ? clamp01(coveredBeats / totalBeats) : 0;
}

/**
 * Computes run-wide and per-phrase coverage (0..1) combining:
 * 1) Sample-frame coverage (voiced / eligible non-grace samples) — stops staying silent during active notes.
 * 2) Score-note coverage (duration-weighted part notes touched by voiced samples) — stops scrubbing/skipping to 1 phrase.
 */
export function computeRunCoverage(
  samples: readonly PitchSample[],
  score: SongScore,
  part: PartName,
): RunCoverageResult {
  const partNotes = getPartNotes(score, part).filter((n) => n.duration_beat > 0);
  const eligibleSamples: PitchSample[] = [];
  const voicedSamples: PitchSample[] = [];
  const eligibleByPhrase = new Map<number, PitchSample[]>();
  const voicedByPhrase = new Map<number, PitchSample[]>();

  for (const sample of samples) {
    if (sample.ms_since_note_onset < ONSET_GRACE_MS) continue;
    eligibleSamples.push(sample);

    let phraseEligible = eligibleByPhrase.get(sample.phrase_index);
    if (!phraseEligible) {
      phraseEligible = [];
      eligibleByPhrase.set(sample.phrase_index, phraseEligible);
    }
    phraseEligible.push(sample);

    if (isScoredVoicedSample(sample)) {
      voicedSamples.push(sample);
      let phraseVoiced = voicedByPhrase.get(sample.phrase_index);
      if (!phraseVoiced) {
        phraseVoiced = [];
        voicedByPhrase.set(sample.phrase_index, phraseVoiced);
      }
      phraseVoiced.push(sample);
    }
  }

  const runSampleCoverage =
    eligibleSamples.length > 0 ? voicedSamples.length / eligibleSamples.length : 0;
  const runNoteCoverage =
    partNotes.length > 0
      ? computeNoteDurationCoverage(voicedSamples, partNotes)
      : runSampleCoverage;
  const coverageRatio = roundThousandths(
    clamp01(
      partNotes.length > 0 ? Math.min(runSampleCoverage, runNoteCoverage) : runSampleCoverage,
    ),
  );

  const notesByPhrase = new Map<number, NoteEvent[]>();
  for (const note of partNotes) {
    let bucket = notesByPhrase.get(note.phrase_index);
    if (!bucket) {
      bucket = [];
      notesByPhrase.set(note.phrase_index, bucket);
    }
    bucket.push(note);
  }

  const byPhrase: Record<number, number> = {};
  for (const phrase of score.phrases) {
    const pEligible = eligibleByPhrase.get(phrase.index) ?? [];
    const pVoiced = voicedByPhrase.get(phrase.index) ?? [];
    const pNotes = notesByPhrase.get(phrase.index) ?? [];
    const pSampleCov = pEligible.length > 0 ? pVoiced.length / pEligible.length : 0;
    const pNoteCov = pNotes.length > 0 ? computeNoteDurationCoverage(pVoiced, pNotes) : pSampleCov;
    byPhrase[phrase.index] = roundThousandths(
      clamp01(pNotes.length > 0 ? Math.min(pSampleCov, pNoteCov) : pSampleCov),
    );
  }

  return {
    coverageRatio,
    meetsCoverage: coverageRatio >= MIN_RUN_COVERAGE,
    byPhrase,
  };
}

export function computeGoldenPhraseIndices(
  phraseScores: readonly PhraseScore[],
  phraseCoverageByIndex: Readonly<Record<number, number>>,
): number[] {
  const golden: number[] = [];
  for (const ps of phraseScores) {
    const coverage = phraseCoverageByIndex[ps.phrase_index] ?? 0;
    if (
      ps.accuracy_pct >= MIN_GOLD_PHRASE_ACCURACY &&
      ps.voiced_frames >= MIN_GOLD_PHRASE_VOICED_FRAMES &&
      coverage >= MIN_GOLD_PHRASE_COVERAGE
    ) {
      golden.push(ps.phrase_index);
    }
  }
  return golden.sort((a, b) => a - b);
}

export function computeEarnedTier(input: {
  micEnabled: boolean;
  accuracyPct: number;
  meetsCoverage: boolean;
  phraseScores: readonly PhraseScore[];
  context: RunContext;
}): MasteryTier {
  const { micEnabled, accuracyPct, meetsCoverage, phraseScores, context } = input;
  if (!micEnabled || !meetsCoverage) return 0;

  const totalVoiced = phraseScores.reduce((acc, ps) => acc + ps.voiced_frames, 0);
  if (totalVoiced <= 0) return 0;

  const voicedPhrases = phraseScores.filter((ps) => ps.voiced_frames > 0);
  const allVoicedPhrasesSolid =
    voicedPhrases.length > 0 && voicedPhrases.every((ps) => ps.accuracy_pct >= 75);

  if (
    !context.isLoop &&
    context.scaffoldMode === "off" &&
    context.tempoScale >= 0.99 &&
    accuracyPct >= 90 &&
    allVoicedPhrasesSolid
  ) {
    return 4;
  }

  if (
    !context.isLoop &&
    (context.scaffoldMode === "blend" || context.scaffoldMode === "off") &&
    context.tempoScale >= 0.9 &&
    accuracyPct >= 80
  ) {
    return 3;
  }

  if (accuracyPct >= 70) {
    return 2;
  }

  return 1;
}

/**
 * Computes the longest continuous in-pocket streak in seconds.
 * Brief onset-grace frames between adjacent notes bridge a streak without extending its end beat,
 * while silent frames, off-pitch frames, verse wraps, or rests (> 0.5s gap) close the streak.
 */
export function computeLongestStreakSec(
  samples: readonly PitchSample[],
  defaultBpm: number,
  tempoScale: number,
  unitsPerBeat = 1,
): number {
  if (samples.length === 0) return 0;
  const effectiveUnitsPerMin =
    effectiveMusicalBpm(defaultBpm, tempoScale) * Math.max(1, unitsPerBeat);
  if (effectiveUnitsPerMin <= 0) return 0;
  const secPerBeat = 60 / effectiveUnitsPerMin;

  let maxStreakSec = 0;
  let streakStartBeat: number | null = null;
  let streakEndBeat: number | null = null;
  let lastSeenBeat: number | null = null;

  const closeStreak = () => {
    if (streakStartBeat !== null && streakEndBeat !== null) {
      const dur = Math.max(0, (streakEndBeat - streakStartBeat) * secPerBeat);
      if (dur > maxStreakSec) {
        maxStreakSec = dur;
      }
    }
    streakStartBeat = null;
    streakEndBeat = null;
  };

  for (const sample of samples) {
    if (lastSeenBeat !== null) {
      const deltaBeat = sample.beat - lastSeenBeat;
      if (deltaBeat < -0.05 || deltaBeat * secPerBeat > MAX_STREAK_GAP_SEC) {
        closeStreak();
      }
    }
    lastSeenBeat = sample.beat;

    if (sample.ms_since_note_onset < ONSET_GRACE_MS) {
      // Onset grace bridges consecutive notes without breaking or artificially inflating the streak.
      continue;
    }

    if (isScoredVoicedSample(sample)) {
      const absCents = Math.abs(
        octaveEquivalentCents(sample.detected_hz as number, sample.midi_target),
      );
      if (absCents <= CHORAL_POCKET_CENTS) {
        if (streakStartBeat === null) {
          streakStartBeat = sample.beat;
        }
        streakEndBeat = sample.beat;
        continue;
      }
    }

    closeStreak();
  }

  closeStreak();
  return roundTenths(maxStreakSec);
}

/**
 * Returns at most 1 plain-English coaching tip (or null if nothing clear stands out).
 */
export function computeCoachTip(
  samples: readonly PitchSample[],
  score: SongScore,
  part: PartName,
  longestStreakSec: number,
): string | null {
  const voiced = samples.filter(isScoredVoicedSample);
  if (voiced.length > 0) {
    const partNotes = getPartNotes(score, part);
    let partMaxMidi = Number.NEGATIVE_INFINITY;
    for (const note of partNotes) {
      if (note.midi > partMaxMidi) partMaxMidi = note.midi;
    }
    if (!Number.isFinite(partMaxMidi)) {
      for (const s of voiced) {
        if (s.midi_target > partMaxMidi) partMaxMidi = s.midi_target;
      }
    }

    const highThreshold = partMaxMidi - 4;
    let highSum = 0;
    let highCount = 0;
    let restSum = 0;
    let restCount = 0;
    let totalSum = 0;

    for (const s of voiced) {
      const signed = octaveEquivalentCents(s.detected_hz as number, s.midi_target);
      totalSum += signed;
      if (s.midi_target >= highThreshold) {
        highSum += signed;
        highCount += 1;
      } else {
        restSum += signed;
        restCount += 1;
      }
    }

    if (highCount >= HIGH_NOTE_MIN_FRAMES && restCount > 0) {
      const highBias = highSum / highCount;
      const restBias = restSum / restCount;
      const absHigh = Math.abs(highBias);
      const absRest = Math.abs(restBias);
      if (absHigh >= BIAS_TIP_THRESHOLD_CENTS && absHigh - absRest >= HIGH_NOTE_BIAS_MARGIN_CENTS) {
        const dir = highBias < 0 ? "flat" : "sharp";
        return `You tend to sing ~${Math.round(absHigh)}¢ ${dir} on high notes`;
      }
    }

    if (voiced.length >= OVERALL_BIAS_MIN_FRAMES) {
      const meanSigned = totalSum / voiced.length;
      const absMean = Math.abs(meanSigned);
      if (absMean >= BIAS_TIP_THRESHOLD_CENTS) {
        const dir = meanSigned < 0 ? "flat" : "sharp";
        return `You tend to sing ~${Math.round(absMean)}¢ ${dir} overall`;
      }
    }
  }

  if (longestStreakSec >= STREAK_TIP_MIN_SEC) {
    return `Longest in-tune streak: ${longestStreakSec.toFixed(1)}s`;
  }

  return null;
}

function findWeakestVoicedPhrase(phraseScores: readonly PhraseScore[]): PhraseScore | null {
  let weakest: PhraseScore | null = null;
  for (const ps of phraseScores) {
    if (ps.voiced_frames <= 0) continue;
    if (
      !weakest ||
      ps.accuracy_pct < weakest.accuracy_pct ||
      (ps.accuracy_pct === weakest.accuracy_pct && ps.mean_abs_cents > weakest.mean_abs_cents)
    ) {
      weakest = ps;
    }
  }
  return weakest;
}

export function pickNextStep(input: {
  accuracyPct: number;
  meetsCoverage: boolean;
  earnedTier: MasteryTier;
  phraseScores: readonly PhraseScore[];
  context: RunContext;
}): NextStepSuggestion {
  const { accuracyPct, meetsCoverage, earnedTier, phraseScores, context } = input;

  const weakest = findWeakestVoicedPhrase(phraseScores);
  if (weakest && weakest.accuracy_pct < 60) {
    const shouldEaseTempo = context.tempoScale > 0.85;
    const shouldEaseScaffold = context.scaffoldMode === "off";
    const suggestion: NextStepSuggestion = {
      kind: "practice-phrase",
      label: `Practice Phrase ${weakest.phrase_index + 1}`,
      phraseIndex: weakest.phrase_index,
    };
    if (shouldEaseTempo && shouldEaseScaffold) {
      suggestion.sublabel = "Ease to 85% speed with Lead guide";
      suggestion.nextTempo = 0.85;
      suggestion.nextScaffold = "lead";
    } else if (shouldEaseTempo) {
      suggestion.sublabel = "Slow down to 85% speed";
      suggestion.nextTempo = 0.85;
    } else if (shouldEaseScaffold) {
      suggestion.sublabel = "Switch to Lead guide";
      suggestion.nextScaffold = "lead";
    }
    return suggestion;
  }

  if (accuracyPct >= 80 && meetsCoverage && context.scaffoldMode === "solo") {
    return {
      kind: "step-up-scaffold",
      label: "Try Lead Mode",
      sublabel: "Bring in the other parts softly",
      nextScaffold: "lead",
    };
  }

  if (accuracyPct >= 80 && meetsCoverage && context.scaffoldMode === "lead") {
    return {
      kind: "step-up-scaffold",
      label: "Try Blend Mode",
      sublabel: "Sing with all four parts equal",
      nextScaffold: "blend",
    };
  }

  if (accuracyPct >= 80 && meetsCoverage && context.tempoScale < 0.95) {
    return {
      kind: "step-up-tempo",
      label: "Try Full Speed",
      sublabel: "Step up to 100% tempo",
      nextTempo: 1,
    };
  }

  if (earnedTier >= 3 && context.nextSundaySong) {
    return {
      kind: "next-song",
      label: "Next Sunday Song",
      sublabel: context.nextSundaySong.title,
      nextSongSlug: context.nextSundaySong.song_slug,
    };
  }

  if (
    accuracyPct >= 85 &&
    meetsCoverage &&
    context.scaffoldMode === "blend" &&
    context.tempoScale >= 0.95
  ) {
    return {
      kind: "step-up-scaffold",
      label: "Try Acapella",
      sublabel: "Mute your part to aim for Mastered",
      nextScaffold: "off",
    };
  }

  return {
    kind: "sing-again",
    label: "Sing Again",
    ...(!meetsCoverage ? { sublabel: "Sing more of the song to earn a medal" } : {}),
  };
}

export function computeRunInsights(input: ComputeRunInsightsInput): RunInsights {
  const {
    score,
    part,
    samples,
    phraseScores,
    micEnabled,
    previousBestPct,
    previousMastery,
    context,
  } = input;

  const accuracyPct = micEnabled ? roundTenths(input.accuracyPct) : 0;
  const previousTier: MasteryTier = previousMastery?.tier ?? 0;
  const isFirstRun =
    previousBestPct === null && (previousMastery === null || previousMastery.runs === 0);

  if (!micEnabled) {
    return {
      accuracyPct: 0,
      coverageRatio: 0,
      meetsCoverage: false,
      isFirstRun,
      isTruePersonalBest: false,
      previousTier,
      earnedTier: 0,
      tierUp: false,
      goldenPhraseIndices: [],
      longestStreakSec: 0,
      coachTip: null,
      nextStep: {
        kind: "sing-again",
        label: "Sing Again",
      },
    };
  }

  const coverage = computeRunCoverage(samples, score, part);
  const goldenPhraseIndices = computeGoldenPhraseIndices(phraseScores, coverage.byPhrase);
  const earnedTier = computeEarnedTier({
    micEnabled,
    accuracyPct,
    meetsCoverage: coverage.meetsCoverage,
    phraseScores,
    context,
  });
  const isTruePersonalBest =
    coverage.meetsCoverage && previousBestPct !== null && accuracyPct > previousBestPct;
  const longestStreakSec = computeLongestStreakSec(
    samples,
    score.default_bpm,
    context.tempoScale,
    scoreUnitsPerBeat(score),
  );
  const coachTip = computeCoachTip(samples, score, part, longestStreakSec);
  const nextStep = pickNextStep({
    accuracyPct,
    meetsCoverage: coverage.meetsCoverage,
    earnedTier,
    phraseScores,
    context,
  });

  return {
    accuracyPct,
    coverageRatio: coverage.coverageRatio,
    meetsCoverage: coverage.meetsCoverage,
    isFirstRun,
    isTruePersonalBest,
    previousTier,
    earnedTier,
    tierUp: earnedTier > previousTier,
    goldenPhraseIndices,
    longestStreakSec,
    coachTip,
    nextStep,
  };
}

export function upgradeMasteryRecord(
  existing: MasteryRecord | null,
  insights: RunInsights,
  ctx: RunContext,
  accuracyPct?: number,
  completedAt?: string,
): MasteryRecord {
  const runAccuracy = roundTenths(accuracyPct ?? insights.accuracyPct);
  const prevTier: MasteryTier = existing?.tier ?? 0;
  const nextTier = (insights.earnedTier > prevTier ? insights.earnedTier : prevTier) as MasteryTier;
  const prevBestPct = existing?.bestPct ?? 0;
  const nextBestPct = insights.meetsCoverage ? Math.max(prevBestPct, runAccuracy) : prevBestPct;

  const nextBestByRung: Partial<Record<ScaffoldMode, number>> = {
    ...(existing?.bestByRung ?? {}),
  };
  if (insights.meetsCoverage && ctx.tempoScale >= 0.9) {
    const prevRung = nextBestByRung[ctx.scaffoldMode] ?? 0;
    nextBestByRung[ctx.scaffoldMode] = Math.max(prevRung, runAccuracy);
  }

  const nextBestGoldPhrases = Math.max(
    existing?.bestGoldPhrases ?? 0,
    insights.goldenPhraseIndices.length,
  );

  return {
    tier: nextTier,
    bestPct: nextBestPct,
    bestByRung: nextBestByRung,
    bestGoldPhrases: nextBestGoldPhrases,
    runs: (existing?.runs ?? 0) + 1,
    lastSungAt: completedAt ?? new Date().toISOString(),
  };
}
