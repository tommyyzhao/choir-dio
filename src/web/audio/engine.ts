import {
  type NoteEvent,
  PART_NAMES,
  type PartName,
  type SongScore,
  scoreForVerse,
} from "../../shared/baml.js";
import {
  type AccompanimentReference,
  type AudioEngine,
  type AudioEngineConfig,
  clampTempoScale,
  effectiveMusicalBpm,
  effectiveScoreUnitsPerMin,
  type LoopRange,
  type PlaybackSnapshot,
  type PlaybackTransportStatus,
  type StagePlaybackState,
  scoreUnitsPerBeat,
  type TimbreId,
} from "../../shared/player-contracts.js";
import {
  SampleBank,
  type SampleBankFetchLike,
  type SampleNeed,
  triggerCountInClick,
  triggerMusicalNote,
} from "./samples.js";
import { type Line, playsSoft, touchNote } from "./touch.js";

const BEAT_TOLERANCE = 0.02;
const COUNT_IN_BEATS = 2;
const LOOKAHEAD_SEC = 0.18;
const SCHEDULER_INTERVAL_MS = 25;

/** The piano was miked at the strings and needs a room. The organ recordings carry their church. */
const REVERB_SEND: Record<TimbreId, number> = { piano: 0.16, organ: 0 };

/** Lifts four part-weighted voices to a normal listening level just under the limiter. */
const VOICE_GAIN = 1.25;

/** Play waits this long for recordings before it falls back to the synth. */
const SAMPLE_WAIT_MS = 1500;

export const DEFAULT_AUDIO_ENGINE_CONFIG: AudioEngineConfig = {
  timbre: "piano",
  tempoScale: 1,
  countInEnabled: true,
  myPart: "Soprano",
  scaffoldMode: "lead",
  audibleParts: {
    Soprano: true,
    Alto: true,
    Tenor: true,
    Bass: true,
  },
  loop: null,
  loopSong: false,
};

export interface PreparedNoteEvent {
  note: NoteEvent;
  startBeat: number;
  endBeat: number;
  effectiveDurationBeat: number;
  effectiveOnsetBeat: number;
  effectiveEndBeat: number;
  triggerAudio: boolean;
}

export interface PlaySegment {
  startBeat: number;
  endBeat: number;
  verseNumber: number;
  arrangementStart: number;
  arrangementEnd: number;
}

export interface PreparedScore {
  score: SongScore;
  /** Verses with their own notes. */
  verses: Map<number, PreparedScore>;
  parts: Record<Line, PreparedNoteEvent[]>;
  amenCodaStartBeat: number;
  segments: PlaySegment[];
  totalArrangementBeats: number;
}

export interface ScheduledNoteSlice {
  /** The verse's notes this one belongs to. */
  from: PreparedScore;
  part: Line;
  midi: number;
  scoreStartBeat: number;
  durationBeat: number;
  unwrappedStartBeat: number;
}

export interface CountInCueBeat {
  beat: number;
  offsetFromStart: number;
  accented: boolean;
  playTonicCue: boolean;
}

export interface WebAudioEngineDeps {
  createAudioContext?: () => AudioContext;
  fetchFn?: SampleBankFetchLike | null;
  nowMs?: () => number;
  visibilityTarget?: {
    readonly visibilityState?: string;
    addEventListener(type: string, listener: () => void): void;
    removeEventListener(type: string, listener: () => void): void;
  } | null;
}

function cloneConfig(config: AudioEngineConfig): AudioEngineConfig {
  return {
    ...config,
    audibleParts: { ...config.audibleParts },
    loop: config.loop ? { ...config.loop } : null,
    loopSong: Boolean(config.loopSong),
  };
}

const LINES: readonly Line[] = [...PART_NAMES, "Instrument"];

export function computePartGain(part: Line, config: AudioEngineConfig): number {
  const { audibleParts } = config;
  // The instrument's own notes go quiet only when every voice is off.
  if (part === "Instrument" ? !PART_NAMES.some((p) => audibleParts[p]) : !audibleParts[part]) {
    return 0;
  }
  // The instrument strikes whole chords, so each of its notes is a little quieter than a voice.
  const other = part === "Instrument" ? 0.45 : 0.65;
  switch (config.scaffoldMode) {
    case "off":
      return part === config.myPart ? 0 : other;
    case "solo":
      return part === config.myPart ? 1.0 : 0;
    case "lead":
      return part === config.myPart ? 0.85 : 0.28;
    case "blend":
      return other;
  }
}

/** The voice the player brings out. The singer's own part stays closest to the beat. */
function leadPart({ scaffoldMode, myPart }: AudioEngineConfig): PartName {
  return scaffoldMode !== "off" ? myPart : myPart === "Soprano" ? "Alto" : "Soprano";
}

/**
 * Finds the start beat of a trailing Amen coda for strophic multi-verse hymns so verses 1..N-1
 * loop cleanly back to beat 0 and the Amen is sung/played only on the final verse.
 * Returns `score.total_beats` when there is no separate trailing Amen coda.
 */
export function findAmenCodaStartBeat(score: SongScore): number {
  if (!score.is_strophic || score.verses.length <= 1) {
    return score.total_beats;
  }

  // 1. Explicit trailing phrase(s) labeled "Amen"
  if (score.phrases.length >= 2) {
    let codaStart = score.total_beats;
    for (let i = score.phrases.length - 1; i >= 1; i--) {
      const phrase = score.phrases[i];
      if (!phrase) break;
      const name = phrase.section_name?.trim() ?? "";
      if (/^amen\b/i.test(name) && phrase.start_beat > 0 && phrase.start_beat < codaStart) {
        codaStart = phrase.start_beat;
      } else {
        break;
      }
    }
    if (codaStart < score.total_beats) {
      return codaStart;
    }
  }

  // 2. Fallback: final verse has trailing "A-men" syllables after all earlier verses end.
  const sortedVerses = [...score.verses].sort((a, b) => a.verse_number - b.verse_number);
  const lastVerse = sortedVerses[sortedVerses.length - 1];
  const earlierVerses = sortedVerses.slice(0, -1);
  if (lastVerse && earlierVerses.length > 0 && lastVerse.syllables.length >= 2) {
    let maxEarlierBeat = -1;
    for (const v of earlierVerses) {
      for (const s of v.syllables) {
        if (s.start_beat > maxEarlierBeat) maxEarlierBeat = s.start_beat;
      }
    }
    const tail = lastVerse.syllables.slice(-2);
    const first = tail[0];
    const second = tail[1];
    if (first && second) {
      const joined = `${first.text}${second.text}`.replace(/[^a-z]/gi, "").toLowerCase();
      if (joined === "amen" && first.start_beat > maxEarlierBeat + 0.25) {
        return first.start_beat;
      }
    }
    const lastSyl = lastVerse.syllables[lastVerse.syllables.length - 1];
    if (
      lastSyl &&
      lastSyl.text.replace(/[^a-z]/gi, "").toLowerCase() === "amen" &&
      lastSyl.start_beat > maxEarlierBeat + 0.25
    ) {
      return lastSyl.start_beat;
    }
  }

  return score.total_beats;
}

/** Rest inserted before each verse after the first (positions hold at the next verse's beat 0). */
export const VERSE_GAP_BEATS = 2;

/**
 * Builds the contiguous playback segment arrangement across all verses of a song.
 * Strophic hymns automatically cycle verse 1..N, skipping any trailing Amen coda until verse N.
 */
export function buildPlaySegments(score: SongScore): {
  amenCodaStartBeat: number;
  segments: PlaySegment[];
  totalArrangementBeats: number;
} {
  const amenCodaStartBeat = findAmenCodaStartBeat(score);
  const segments: PlaySegment[] = [];
  let cursor = 0;

  if (score.is_strophic && score.verses.length > 1) {
    const sortedVerses = [...score.verses].sort((a, b) => a.verse_number - b.verse_number);
    for (let i = 0; i < sortedVerses.length; i++) {
      const verse = sortedVerses[i];
      if (!verse) continue;
      const isLast = i === sortedVerses.length - 1;
      const endBeat = isLast ? score.total_beats : Math.max(0.5, amenCodaStartBeat);
      const len = Math.max(0.5, endBeat);
      // Silent breather before verses 2..N so singers can find the new verse line.
      const gap = i === 0 ? 0 : VERSE_GAP_BEATS;
      segments.push({
        startBeat: 0,
        endBeat,
        verseNumber: verse.verse_number,
        arrangementStart: cursor + gap,
        arrangementEnd: cursor + gap + len,
      });
      cursor += gap + len;
    }
  } else {
    const firstVerse = score.verses[0]?.verse_number ?? 1;
    const endBeat = Math.max(0.5, score.total_beats);
    segments.push({
      startBeat: 0,
      endBeat,
      verseNumber: firstVerse,
      arrangementStart: 0,
      arrangementEnd: endBeat,
    });
    cursor = endBeat;
  }

  return { amenCodaStartBeat, segments, totalArrangementBeats: cursor };
}

export function resolveArrangementPosition(
  segments: readonly PlaySegment[],
  totalArrangementBeats: number,
  rawArrangementBeat: number,
  loopSong: boolean,
): { beat: number; verseNumber: number; segmentIndex: number } {
  const firstSeg = segments[0];
  if (!firstSeg || totalArrangementBeats <= 0) {
    return { beat: 0, verseNumber: 1, segmentIndex: 0 };
  }

  const pos = loopSong
    ? ((rawArrangementBeat % totalArrangementBeats) + totalArrangementBeats) % totalArrangementBeats
    : Math.max(0, Math.min(totalArrangementBeats, rawArrangementBeat));

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (!seg) continue;
    const isLast = i === segments.length - 1;
    if (pos < seg.arrangementEnd - 1e-6 || isLast) {
      const offset = Math.max(0, Math.min(seg.endBeat - seg.startBeat, pos - seg.arrangementStart));
      return {
        beat: seg.startBeat + offset,
        verseNumber: seg.verseNumber,
        segmentIndex: i,
      };
    }
  }

  const last = segments[segments.length - 1] ?? firstSeg;
  return { beat: last.endBeat, verseNumber: last.verseNumber, segmentIndex: segments.length - 1 };
}

export function findArrangementBeatForVerse(
  segments: readonly PlaySegment[],
  verseNumber: number,
  scoreBeat: number,
): number {
  const seg = segments.find((s) => s.verseNumber === verseNumber) ?? segments[0];
  if (!seg) return Math.max(0, scoreBeat);
  const clamped = Math.max(seg.startBeat, Math.min(seg.endBeat, scoreBeat));
  return seg.arrangementStart + (clamped - seg.startBeat);
}

export function prepareScoreTimeline(score: SongScore): PreparedScore {
  const preparedParts = {} as Record<Line, PreparedNoteEvent[]>;

  for (const part of LINES) {
    const written = part === "Instrument" ? score.accompaniment : score.parts[part];
    const rawNotes = [...(written ?? [])].sort((a, b) => a.start_beat - b.start_beat);
    const prepared: PreparedNoteEvent[] = rawNotes.map((note) => ({
      note,
      startBeat: note.start_beat,
      endBeat: note.start_beat + note.duration_beat,
      effectiveDurationBeat: note.duration_beat,
      effectiveOnsetBeat: note.start_beat,
      effectiveEndBeat: note.start_beat + note.duration_beat,
      triggerAudio: true,
    }));

    // Walk forward to link tied continuations (!articulated on identical contiguous MIDI).
    for (let i = 1; i < prepared.length; i++) {
      const prev = prepared[i - 1];
      const curr = prepared[i];
      if (!prev || !curr) continue;
      const isContiguous = Math.abs(curr.startBeat - prev.endBeat) <= BEAT_TOLERANCE;
      if (!curr.note.articulated && curr.note.midi === prev.note.midi && isContiguous) {
        curr.triggerAudio = false;
        curr.effectiveOnsetBeat = prev.effectiveOnsetBeat;
      }
    }

    // Accumulate full sustained duration onto the tie head and propagate effectiveEndBeat to continuations.
    for (let i = prepared.length - 1; i >= 0; i--) {
      const curr = prepared[i];
      if (!curr || curr.triggerAudio) continue;
      for (let j = i - 1; j >= 0; j--) {
        const head = prepared[j];
        if (!head) break;
        if (head.triggerAudio) {
          const totalEnd = Math.max(head.effectiveEndBeat, curr.endBeat);
          head.effectiveDurationBeat = totalEnd - head.startBeat;
          head.effectiveEndBeat = totalEnd;
          for (let k = j + 1; k <= i; k++) {
            const member = prepared[k];
            if (member) member.effectiveEndBeat = totalEnd;
          }
          break;
        }
      }
    }

    preparedParts[part] = prepared;
  }

  const { amenCodaStartBeat, segments, totalArrangementBeats } = buildPlaySegments(score);
  const verses = new Map<number, PreparedScore>();
  for (const own of score.verse_music ?? []) {
    const prepared = prepareScoreTimeline(scoreForVerse(score, own.verses[0]));
    for (const verse of own.verses) verses.set(verse, prepared);
  }
  return {
    score,
    verses,
    parts: preparedParts,
    amenCodaStartBeat,
    segments,
    totalArrangementBeats,
  };
}

const notesOf = (prepared: PreparedScore, verse: number): PreparedScore =>
  prepared.verses.get(verse) ?? prepared;

/**
 * An instrument has one key per pitch, so voices in unison strike it once, at the loudest voice's level.
 * ponytail: after a change of part or mode, a shared note already sounding keeps its old level.
 */
export function strikeOnce(
  slices: readonly ScheduledNoteSlice[],
  config: AudioEngineConfig,
): ScheduledNoteSlice[] {
  const rank = (s: ScheduledNoteSlice) =>
    computePartGain(s.part, config) * 100 +
    (s.part === config.myPart ? 10 : 0) -
    LINES.indexOf(s.part);
  return slices.filter(
    (s) =>
      !slices.some(
        (o) =>
          o.midi === s.midi &&
          Math.abs(o.unwrappedStartBeat - s.unwrappedStartBeat) <= BEAT_TOLERANCE &&
          o.durationBeat >= s.durationBeat - BEAT_TOLERANCE &&
          rank(o) > rank(s),
      ),
  );
}

export function normalizeLoopRange(score: SongScore, loop: LoopRange | null): LoopRange | null {
  if (!loop) return null;
  const startBeat = Math.max(0, Math.min(score.total_beats, loop.startBeat));
  const endBeat = Math.max(0, Math.min(score.total_beats, loop.endBeat));
  if (!Number.isFinite(startBeat) || !Number.isFinite(endBeat) || endBeat - startBeat <= 0.05) {
    return null;
  }
  return {
    startBeat,
    endBeat,
    phraseIndex: loop.phraseIndex,
  };
}

export function isDownbeatAtBeat(
  beat: number,
  beatsPerMeasure: number,
  pickupBeats: number,
): boolean {
  if (beatsPerMeasure <= 0) return true;
  const shifted = beat - pickupBeats;
  const mod = ((shifted % beatsPerMeasure) + beatsPerMeasure) % beatsPerMeasure;
  return mod < BEAT_TOLERANCE || beatsPerMeasure - mod < BEAT_TOLERANCE;
}

export function computeCountInCues(
  anchorBeat: number,
  beatsPerMeasure: number,
  pickupBeats: number,
  countInBeats = COUNT_IN_BEATS,
  unitsPerBeat = 1,
): CountInCueBeat[] {
  const stepUnits = Math.max(1, unitsPerBeat);
  const cues: CountInCueBeat[] = [];
  for (let step = 0; step < countInBeats; step++) {
    const beat = anchorBeat - (countInBeats - step) * stepUnits;
    cues.push({
      beat,
      offsetFromStart: step,
      accented: isDownbeatAtBeat(beat, beatsPerMeasure, pickupBeats),
      playTonicCue: step === 0,
    });
  }
  return cues;
}

export function mapPlayElapsedToScoreBeat(
  playStartBeat: number,
  playElapsedBeats: number,
  totalBeats: number,
  loop: LoopRange | null,
): number {
  const elapsed = Math.max(0, playElapsedBeats);
  if (!loop) {
    return Math.min(totalBeats, playStartBeat + elapsed);
  }
  const loopLen = loop.endBeat - loop.startBeat;
  if (loopLen <= 0) {
    return Math.min(totalBeats, playStartBeat + elapsed);
  }
  if (playStartBeat < loop.startBeat) {
    const preLoopSpan = loop.startBeat - playStartBeat;
    if (elapsed < preLoopSpan) {
      return playStartBeat + elapsed;
    }
    const inLoopElapsed = elapsed - preLoopSpan;
    return loop.startBeat + (inLoopElapsed % loopLen);
  }
  const startOffset =
    playStartBeat >= loop.endBeat ? 0 : Math.max(0, playStartBeat - loop.startBeat);
  return loop.startBeat + ((startOffset + elapsed) % loopLen);
}

export function findPhraseIndexAtBeat(score: SongScore | null, beat: number): number | null {
  if (!score) return null;
  for (const phrase of score.phrases) {
    if (beat >= phrase.start_beat - 1e-6 && beat < phrase.end_beat - 1e-6) {
      return phrase.index;
    }
  }
  return null;
}

export function findStartingMidiForPart(
  prepared: PreparedScore,
  part: PartName,
  beat?: number,
): number | null {
  const notes = prepared.parts[part];
  if (!notes || notes.length === 0) return null;
  if (beat === undefined) {
    return notes[0]?.note.midi ?? null;
  }
  const active = notes.find((n) => beat >= n.startBeat - 1e-6 && beat < n.endBeat - 1e-6);
  if (active) return active.note.midi;
  const upcoming = notes.find((n) => n.startBeat >= beat - 1e-6);
  return upcoming?.note.midi ?? notes[0]?.note.midi ?? null;
}

export function computeTonicCueMidi(score: SongScore, referenceMidi: number | null): number {
  const tonicPc = ((score.key_tonic_pc % 12) + 12) % 12;
  const anchor = referenceMidi ?? 60;
  const baseOctave = Math.floor(anchor / 12) * 12 + tonicPc;
  const candidates = [baseOctave - 12, baseOctave, baseOctave + 12];
  let best = baseOctave;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    const dist = Math.abs(candidate - anchor);
    if (dist < bestDist) {
      bestDist = dist;
      best = candidate;
    }
  }
  return best;
}

export function computeAccompanimentAtBeat(
  prepared: PreparedScore,
  beat: number,
  config: AudioEngineConfig,
  out?: AccompanimentReference,
): AccompanimentReference {
  const target: AccompanimentReference = out ?? {
    activeMidis: [],
    accompanimentGain: 0,
    myPartMidi: null,
    phraseIndex: null,
    msSinceNoteOnset: 0,
  };
  target.activeMidis.length = 0;

  const { score, parts } = prepared;
  if (beat < 0 || beat >= score.total_beats) {
    target.accompanimentGain = 0;
    target.myPartMidi = null;
    target.phraseIndex = null;
    target.msSinceNoteOnset = 0;
    target.msUntilNoteEnd = undefined;
    target.adjacentPartMidi = null;
    return target;
  }

  const effectiveUnitsPerMin = effectiveScoreUnitsPerMin(score, config.tempoScale);
  const msPerBeat =
    effectiveUnitsPerMin > 0 ? 60_000 / effectiveUnitsPerMin : Number.POSITIVE_INFINITY;
  const rawLoop = config.loop;
  const loopStart =
    rawLoop &&
    Number.isFinite(rawLoop.startBeat) &&
    Number.isFinite(rawLoop.endBeat) &&
    Math.min(score.total_beats, rawLoop.endBeat) - Math.max(0, rawLoop.startBeat) > 0.05
      ? Math.max(0, Math.min(score.total_beats, rawLoop.startBeat))
      : null;

  let myPartMidi: number | null = null;
  let msSinceNoteOnset = 0;
  let msUntilNoteEnd: number | undefined;
  let adjacentPartMidi: number | null = null;
  let maxActiveGain = 0;
  const activeMidis = target.activeMidis;

  for (let p = 0; p < PART_NAMES.length; p++) {
    const part = PART_NAMES[p];
    if (!part) continue;
    const notes = parts[part];
    let active: PreparedNoteEvent | undefined;
    let activeIdx = -1;
    let nextUpcoming: PreparedNoteEvent | undefined;
    for (let i = 0; i < notes.length; i++) {
      const candidate = notes[i];
      if (!candidate) continue;
      if (beat >= candidate.startBeat - 1e-6 && beat < candidate.endBeat - 1e-6) {
        active = candidate;
        activeIdx = i;
        break;
      }
      if (candidate.startBeat > beat + 1e-6) {
        nextUpcoming = candidate;
        break;
      }
    }
    if (!active) {
      // Allow brief early entrance anticipation (<= 90ms before an upcoming note after a rest).
      if (part === config.myPart && nextUpcoming) {
        const msBeforeStart = (nextUpcoming.startBeat - beat) * msPerBeat;
        if (msBeforeStart <= 90) {
          myPartMidi = nextUpcoming.note.midi;
          msSinceNoteOnset = 0;
          msUntilNoteEnd = (nextUpcoming.effectiveEndBeat - beat) * msPerBeat;
        }
      }
      continue;
    }

    if (part === config.myPart) {
      myPartMidi = active.note.midi;
      const onsetBeat =
        loopStart !== null && beat >= loopStart
          ? Math.max(active.effectiveOnsetBeat, loopStart)
          : active.effectiveOnsetBeat;
      msSinceNoteOnset = Number.isFinite(msPerBeat)
        ? Math.max(0, (beat - onsetBeat) * msPerBeat)
        : 0;
      msUntilNoteEnd = Number.isFinite(msPerBeat)
        ? Math.max(0, (active.effectiveEndBeat - beat) * msPerBeat)
        : undefined;

      if (msSinceNoteOnset <= 110 && activeIdx > 0) {
        const prev = notes[activeIdx - 1];
        if (prev && active.startBeat - prev.endBeat <= 0.5 && prev.note.midi !== active.note.midi) {
          adjacentPartMidi = prev.note.midi;
        }
      } else if (
        msUntilNoteEnd !== undefined &&
        msUntilNoteEnd <= 110 &&
        activeIdx + 1 < notes.length
      ) {
        const next = notes[activeIdx + 1];
        if (next && next.startBeat - active.endBeat <= 0.5 && next.note.midi !== active.note.midi) {
          adjacentPartMidi = next.note.midi;
        }
      }
    }

    const gain = computePartGain(part, config);
    if (gain > 0) {
      const midi = active.note.midi;
      let duplicate = false;
      for (let k = 0; k < activeMidis.length; k++) {
        if (activeMidis[k] === midi) {
          duplicate = true;
          break;
        }
      }
      if (!duplicate) {
        activeMidis.push(midi);
      }
      if (gain > maxActiveGain) {
        maxActiveGain = gain;
      }
    }
  }

  const instrumentGain = computePartGain("Instrument", config);
  if (instrumentGain > 0) {
    for (const { note, startBeat, endBeat } of parts.Instrument) {
      if (startBeat > beat + 1e-6) break;
      if (beat >= endBeat - 1e-6) continue;
      if (!activeMidis.includes(note.midi)) activeMidis.push(note.midi);
      maxActiveGain = Math.max(maxActiveGain, instrumentGain);
    }
  }

  for (let i = 1; i < activeMidis.length; i++) {
    const key = activeMidis[i] as number;
    let j = i - 1;
    while (j >= 0 && (activeMidis[j] as number) > key) {
      activeMidis[j + 1] = activeMidis[j] as number;
      j--;
    }
    activeMidis[j + 1] = key;
  }

  target.accompanimentGain = activeMidis.length > 0 ? maxActiveGain : 0;
  target.myPartMidi = myPartMidi;
  target.phraseIndex = findPhraseIndexAtBeat(score, beat);
  target.msSinceNoteOnset = msSinceNoteOnset;
  target.msUntilNoteEnd = msUntilNoteEnd;
  target.adjacentPartMidi = adjacentPartMidi;
  return target;
}

function emitSlicesForWindow(params: {
  prepared: PreparedScore;
  slices: ScheduledNoteSlice[];
  segStartUnwrapped: number;
  scoreStart: number;
  scoreEnd: number;
  noteCeilBeat: number;
  isSegmentHeadBoundary: boolean;
  includeInitialSustains: boolean;
}): void {
  const {
    prepared,
    slices,
    segStartUnwrapped,
    scoreStart,
    scoreEnd,
    noteCeilBeat,
    isSegmentHeadBoundary,
    includeInitialSustains,
  } = params;
  if (scoreEnd - scoreStart <= 1e-6) return;

  for (const part of LINES) {
    const notes = prepared.parts[part];
    for (let i = 0; i < notes.length; i++) {
      const entry = notes[i];
      if (!entry) continue;

      const startsInSegment =
        entry.startBeat >= scoreStart - 1e-6 && entry.startBeat < scoreEnd - 1e-6;
      const sustainsIntoStart =
        includeInitialSustains || isSegmentHeadBoundary
          ? entry.startBeat < scoreStart - 1e-6 && entry.endBeat > scoreStart + 1e-6
          : false;

      if (!startsInSegment && !sustainsIntoStart) continue;

      if (startsInSegment) {
        const atBoundaryStart =
          isSegmentHeadBoundary && Math.abs(entry.startBeat - scoreStart) <= BEAT_TOLERANCE;
        if (!entry.triggerAudio && !atBoundaryStart) {
          continue;
        }
        // Clamp to the segment/loop boundary (`noteCeilBeat`), NEVER to the lookahead window `scoreEnd`!
        const clampedEnd = Math.min(entry.effectiveEndBeat, noteCeilBeat);
        const durationBeat = clampedEnd - entry.startBeat;
        if (durationBeat <= 1e-5) continue;
        slices.push({
          from: prepared,
          part,
          midi: entry.note.midi,
          scoreStartBeat: entry.startBeat,
          durationBeat,
          unwrappedStartBeat: segStartUnwrapped + (entry.startBeat - scoreStart),
        });
      } else if (sustainsIntoStart) {
        const clampedEnd = Math.min(entry.effectiveEndBeat, noteCeilBeat);
        const durationBeat = clampedEnd - scoreStart;
        if (durationBeat <= 1e-5) continue;
        slices.push({
          from: prepared,
          part,
          midi: entry.note.midi,
          scoreStartBeat: scoreStart,
          durationBeat,
          unwrappedStartBeat: segStartUnwrapped,
        });
      }
    }
  }
}

/**
 * Collects note attack slices across an unwrapped playback beat interval [windowStart, windowEnd).
 * Respects tied continuations, mid-note initial seeks, and seamless loop boundary wrapping
 * with full note durations (never clamping to the lookahead window).
 */
export function collectScheduledSlices(params: {
  prepared: PreparedScore;
  playStartBeat: number;
  windowStartUnwrapped: number;
  windowEndUnwrapped: number;
  loop: LoopRange | null;
  includeInitialSustains?: boolean;
}): ScheduledNoteSlice[] {
  const {
    prepared,
    playStartBeat,
    windowStartUnwrapped,
    windowEndUnwrapped,
    loop,
    includeInitialSustains = false,
  } = params;
  if (windowEndUnwrapped <= windowStartUnwrapped) return [];

  const slices: ScheduledNoteSlice[] = [];
  const totalBeats = prepared.score.total_beats;

  if (!loop) {
    const segScoreStart = playStartBeat + windowStartUnwrapped;
    const segScoreEnd = Math.min(totalBeats, playStartBeat + windowEndUnwrapped);
    emitSlicesForWindow({
      prepared,
      slices,
      segStartUnwrapped: windowStartUnwrapped,
      scoreStart: segScoreStart,
      scoreEnd: segScoreEnd,
      noteCeilBeat: totalBeats,
      isSegmentHeadBoundary: false,
      includeInitialSustains: includeInitialSustains && windowStartUnwrapped <= 1e-6,
    });
    return slices;
  }

  const loopLen = loop.endBeat - loop.startBeat;
  const preLoopSpan = playStartBeat < loop.startBeat ? loop.startBeat - playStartBeat : 0;
  let cursor = windowStartUnwrapped;

  if (cursor < preLoopSpan) {
    const segEndUnwrapped = Math.min(windowEndUnwrapped, preLoopSpan);
    const scoreStart = playStartBeat + cursor;
    const scoreEnd = playStartBeat + segEndUnwrapped;
    emitSlicesForWindow({
      prepared,
      slices,
      segStartUnwrapped: cursor,
      scoreStart,
      scoreEnd,
      noteCeilBeat: loop.endBeat,
      isSegmentHeadBoundary: false,
      includeInitialSustains: includeInitialSustains && cursor <= 1e-6,
    });
    cursor = segEndUnwrapped;
  }

  if (cursor >= windowEndUnwrapped) {
    return slices;
  }

  const startOffset =
    playStartBeat >= loop.startBeat && playStartBeat < loop.endBeat
      ? playStartBeat - loop.startBeat
      : 0;

  while (cursor < windowEndUnwrapped - 1e-7) {
    const loopElapsed = cursor - preLoopSpan;
    const cyclePos = (startOffset + loopElapsed) % loopLen;
    const remainingInCycle = loopLen - cyclePos;
    const take = Math.min(windowEndUnwrapped - cursor, remainingInCycle);
    const scoreStart = loop.startBeat + cyclePos;
    const scoreEnd = scoreStart + take;
    const isLoopHead = Math.abs(cyclePos) <= 1e-6 && cursor > 1e-6;
    const isInitial = cursor <= 1e-6;
    emitSlicesForWindow({
      prepared,
      slices,
      segStartUnwrapped: cursor,
      scoreStart,
      scoreEnd,
      noteCeilBeat: loop.endBeat,
      isSegmentHeadBoundary: isLoopHead,
      includeInitialSustains: includeInitialSustains && isInitial,
    });
    cursor += take;
  }

  return slices;
}

/**
 * Collects note attack slices across the multi-verse arrangement segments, automatically
 * cycling verses 1..N (skipping Amen on non-final verses) and optionally wrapping the whole song.
 */
export function collectArrangementSlices(params: {
  prepared: PreparedScore;
  startArrangementBeat: number;
  windowStartUnwrapped: number;
  windowEndUnwrapped: number;
  loopSong: boolean;
  includeInitialSustains?: boolean;
}): ScheduledNoteSlice[] {
  const {
    prepared,
    startArrangementBeat,
    windowStartUnwrapped,
    windowEndUnwrapped,
    loopSong,
    includeInitialSustains = false,
  } = params;
  if (windowEndUnwrapped <= windowStartUnwrapped) return [];
  const { segments, totalArrangementBeats } = prepared;
  if (segments.length === 0 || totalArrangementBeats <= 0) return [];

  const slices: ScheduledNoteSlice[] = [];
  let cursor = windowStartUnwrapped;

  while (cursor < windowEndUnwrapped - 1e-7) {
    const rawArr = startArrangementBeat + cursor;
    if (!loopSong && rawArr >= totalArrangementBeats - 1e-6) {
      break;
    }

    const wrappedArr = loopSong
      ? ((rawArr % totalArrangementBeats) + totalArrangementBeats) % totalArrangementBeats
      : Math.max(0, rawArr);

    let seg = segments[segments.length - 1] as PlaySegment;
    for (let i = 0; i < segments.length; i++) {
      const cand = segments[i];
      if (cand && wrappedArr < cand.arrangementEnd - 1e-6) {
        seg = cand;
        break;
      }
    }

    if (wrappedArr < seg.arrangementStart - 1e-6) {
      // Inside the inter-verse gap: emit nothing, jump to the verse head.
      cursor = Math.min(windowEndUnwrapped, cursor + (seg.arrangementStart - wrappedArr));
      continue;
    }
    const offsetInSeg = Math.max(0, wrappedArr - seg.arrangementStart);
    const remainingInSeg = Math.max(0, seg.endBeat - seg.startBeat - offsetInSeg);
    if (remainingInSeg <= 1e-6) {
      cursor += 1e-4;
      continue;
    }

    const take = Math.min(windowEndUnwrapped - cursor, remainingInSeg);
    const scoreStart = seg.startBeat + offsetInSeg;
    const scoreEnd = scoreStart + take;
    const isSegHead = offsetInSeg <= 1e-6 && cursor > 1e-6;
    const isInitial = cursor <= 1e-6;

    emitSlicesForWindow({
      prepared: notesOf(prepared, seg.verseNumber),
      slices,
      segStartUnwrapped: cursor,
      scoreStart,
      scoreEnd,
      noteCeilBeat: seg.endBeat,
      isSegmentHeadBoundary: isSegHead,
      includeInitialSustains: includeInitialSustains && isInitial,
    });
    cursor += take;
  }

  return slices;
}

/**
 * Generates a compact stereo warm-sanctuary early-reflections + hall tail impulse response.
 * Deterministic PRNG ensures zero runtime network fetches and consistent acoustics.
 */
function buildSanctuaryImpulse(ctx: AudioContext): AudioBuffer | null {
  if (typeof ctx.createBuffer !== "function") return null;
  const sampleRate = ctx.sampleRate || 44_100;
  const durationSec = 0.72;
  const length = Math.max(1024, Math.floor(sampleRate * durationSec));
  const buffer = ctx.createBuffer(2, length, sampleRate);

  const earlyTaps: readonly [number, number, number][] = [
    [0.011, 0.55, 0.38],
    [0.019, 0.36, 0.52],
    [0.029, 0.4, 0.28],
    [0.043, 0.24, 0.34],
  ];

  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    let seed = ch === 0 ? 0x2f6e2b1 : 0x5c4a19d;
    let lp = 0;
    for (let i = 0; i < length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const white = (seed / 4_294_967_296) * 2 - 1;
      const t = i / sampleRate;
      const damp = Math.min(0.92, 0.45 + t * 0.65);
      lp = lp * damp + white * (1 - damp);
      const decay = Math.exp(-t * 5.6);
      const diffuse = t > 0.014 ? lp * decay * 0.24 : 0;
      data[i] = diffuse;
    }

    for (const [sec, gainL, gainR] of earlyTaps) {
      const idx = Math.floor(sec * sampleRate);
      if (idx > 0 && idx < length - 2) {
        const g = ch === 0 ? gainL : gainR;
        data[idx] = (data[idx] ?? 0) + g * 0.42;
        data[idx + 1] = (data[idx + 1] ?? 0) + g * 0.18;
      }
    }
  }
  return buffer;
}

// Shared browser singletons keep AudioContext + decoded Salamander sample buffers warm across
// song switches while StageView still cleanly remounts per song with zero stale state leaks.
let sharedBrowserAudioContext: AudioContext | null = null;
let sharedBrowserSampleBank: SampleBank | null = null;

function getSharedSampleBank(): SampleBank {
  sharedBrowserSampleBank ??= new SampleBank();
  return sharedBrowserSampleBank;
}

export class WebAudioEngine implements AudioEngine {
  private config: AudioEngineConfig;
  private readonly deps: WebAudioEngineDeps;
  private readonly sampleBank: SampleBank;
  private readonly useSharedSingletons: boolean;
  private ownsAudioCtx = true;
  private prepared: PreparedScore | null = null;
  private audioCtx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private busInput: AudioNode | null = null;
  private reverbSendGain: GainNode | null = null;
  private cadenceBus: GainNode | null = null;
  private partGains: Record<Line, GainNode> | null = null;
  private loopbackDest: MediaStreamAudioDestinationNode | null = null;
  private loopbackStream: MediaStream | null = null;

  private status: PlaybackTransportStatus = "stopped";
  private pausedBeat = 0;
  private pausedVerseNumber = 1;
  private pausedCountInRemaining = 0;
  private countInTargetBeat = 0;
  private countInTargetVerse = 1;
  private countInStartTimeSec = 0;
  private countInStartRemaining = 0;
  private playStartBeat = 0;
  private playStartArrangementBeat = 0;
  private playStartTimeSec = 0;
  private scheduledUnwrappedBeat = 0;
  private includeInitialSustains = false;
  private lastEmittedPhraseIndex = -1;
  private lastEmittedVerseNumber = 1;

  private schedulerTimer: ReturnType<typeof setInterval> | null = null;
  private readonly activeStops = new Set<() => void>();
  private readonly songEndListeners = new Set<() => void>();
  private readonly stateChangeListeners = new Set<(state: Partial<StagePlaybackState>) => void>();
  private samplesLoaded = false;
  private samplesUsingSynthFallback = true;
  private disposed = false;
  private visibilityListener: (() => void) | null = null;

  constructor(initialConfig?: Partial<AudioEngineConfig>, deps?: WebAudioEngineDeps) {
    this.deps = deps ?? {};
    this.config = {
      ...cloneConfig(DEFAULT_AUDIO_ENGINE_CONFIG),
      ...initialConfig,
      audibleParts: {
        ...DEFAULT_AUDIO_ENGINE_CONFIG.audibleParts,
        ...initialConfig?.audibleParts,
      },
      loop: initialConfig?.loop ? { ...initialConfig.loop } : null,
      loopSong: Boolean(initialConfig?.loopSong),
    };
    this.config.tempoScale = clampTempoScale(this.config.tempoScale);
    this.useSharedSingletons = !deps?.createAudioContext && !deps?.fetchFn;
    this.sampleBank = this.useSharedSingletons
      ? getSharedSampleBank()
      : new SampleBank({ fetchFn: deps?.fetchFn });
    if (this.sampleBank.hasDecodedSamples(this.config.timbre)) {
      this.samplesLoaded = true;
      this.samplesUsingSynthFallback = false;
    }
    this.attachVisibilityListener();
  }

  get context(): AudioContext | null {
    return this.audioCtx;
  }

  get outputLatencySec(): number {
    const ctx = this.audioCtx as
      | (AudioContext & { outputLatency?: number; baseLatency?: number })
      | null;
    if (!ctx) return 0;
    const out =
      typeof ctx.outputLatency === "number" && Number.isFinite(ctx.outputLatency)
        ? ctx.outputLatency
        : 0;
    const base =
      typeof ctx.baseLatency === "number" && Number.isFinite(ctx.baseLatency) ? ctx.baseLatency : 0;
    return Math.max(0, Math.min(0.4, out + base));
  }

  /** Safari before 18.4 has no outputLatency, which hides Bluetooth delay. */
  get reportsOutputLatency(): boolean {
    return typeof this.audioCtx?.outputLatency === "number";
  }

  ensureContext(): AudioContext | null {
    return this.audioCtx ?? this.tryCreateAudioContextSync();
  }

  get currentTime(): number {
    if (this.audioCtx) return this.audioCtx.currentTime;
    if (this.deps.nowMs) return this.deps.nowMs() / 1000;
    return 0;
  }

  async loadScore(score: SongScore): Promise<void> {
    this.stop();
    this.prepared = prepareScoreTimeline(score);
    this.config.loop = normalizeLoopRange(score, this.config.loop);
    this.pausedBeat = 0;
    this.pausedVerseNumber = this.prepared.segments[0]?.verseNumber ?? 1;
    this.lastEmittedVerseNumber = this.pausedVerseNumber;
    this.lastEmittedPhraseIndex = findPhraseIndexAtBeat(score, 0) ?? 0;
    this.emitState({
      status: "stopped",
      currentBeat: 0,
      activeVerseNumber: this.pausedVerseNumber,
      countInBeatsRemaining: 0,
      effectiveBpm: this.effectiveBpm(),
      activePhraseIndex: this.lastEmittedPhraseIndex,
      loop: this.config.loop ? { ...this.config.loop } : null,
    });
    void this.preloadTimbre(this.config.timbre).catch(() => {});
  }

  async preloadTimbre(timbre: TimbreId): Promise<void> {
    await this.sampleBank.preload(timbre, this.audioCtx, this.sampleNeeds());
    if (this.audioCtx) {
      await this.sampleBank.decodeCachedBytes(timbre, this.audioCtx);
    }
    const ready = this.sampleBank.hasDecodedSamples(timbre);
    this.samplesLoaded = ready;
    this.samplesUsingSynthFallback = !ready;
    this.emitState({
      samplesLoaded: ready,
      samplesUsingSynthFallback: !ready,
    });
  }

  /** Every pitch in the score, at each hammer weight the player uses for it. */
  private sampleNeeds(): SampleNeed[] {
    const needs = new Map<string, SampleNeed>();
    if (!this.prepared) return [];
    const lead = leadPart(this.config);
    for (const { score, parts } of new Set([this.prepared, ...this.prepared.verses.values()])) {
      for (const part of LINES) {
        for (const { note, triggerAudio } of parts[part]) {
          if (!triggerAudio) continue;
          const soft = playsSoft(score, part, note.midi, note.start_beat, lead);
          needs.set(`${note.midi}${soft}`, { midi: note.midi, soft });
        }
      }
    }
    return [...needs.values()];
  }

  updateConfig(patch: Partial<AudioEngineConfig>): void {
    const prevTempo = this.config.tempoScale;
    const prevTimbre = this.config.timbre;
    const prevLoopSong = Boolean(this.config.loopSong);

    // Re-anchor active clock BEFORE changing tempo or loop so current beat never jumps.
    const tempoWillChange =
      patch.tempoScale !== undefined && clampTempoScale(patch.tempoScale) !== prevTempo;
    const loopWillChange = patch.loop !== undefined;
    const loopSongWillChange =
      patch.loopSong !== undefined && Boolean(patch.loopSong) !== prevLoopSong;
    const snapshotBefore =
      tempoWillChange || loopWillChange || loopSongWillChange ? this.getPlaybackSnapshot() : null;

    if (patch.timbre !== undefined) this.config.timbre = patch.timbre;
    if (patch.tempoScale !== undefined) this.config.tempoScale = clampTempoScale(patch.tempoScale);
    if (patch.countInEnabled !== undefined) this.config.countInEnabled = patch.countInEnabled;
    if (patch.myPart !== undefined) this.config.myPart = patch.myPart;
    if (patch.scaffoldMode !== undefined) this.config.scaffoldMode = patch.scaffoldMode;
    if (patch.loopSong !== undefined) this.config.loopSong = Boolean(patch.loopSong);
    if (patch.audibleParts !== undefined) {
      this.config.audibleParts = { ...this.config.audibleParts, ...patch.audibleParts };
    }
    if (patch.loop !== undefined) {
      this.config.loop = this.prepared
        ? normalizeLoopRange(this.prepared.score, patch.loop)
        : patch.loop
          ? { ...patch.loop }
          : null;
    }
    this.applyPartGainsSmoothly();

    if (this.config.timbre !== prevTimbre) {
      if (this.audioCtx && this.reverbSendGain) {
        this.reverbSendGain.gain.setTargetAtTime(
          REVERB_SEND[this.config.timbre],
          this.audioCtx.currentTime,
          0.03,
        );
      }
      const ready = this.sampleBank.hasDecodedSamples(this.config.timbre);
      this.samplesLoaded = ready;
      this.samplesUsingSynthFallback = !ready;
    }
    if (
      this.config.timbre !== prevTimbre ||
      patch.myPart !== undefined ||
      patch.scaffoldMode !== undefined ||
      patch.audibleParts !== undefined
    ) {
      void this.preloadTimbre(this.config.timbre).catch(() => {});
    }

    if (
      (tempoWillChange || loopWillChange || loopSongWillChange) &&
      snapshotBefore &&
      (this.status === "playing" || this.status === "counting-in")
    ) {
      const now = this.currentTime;
      if (this.status === "counting-in") {
        this.stopActiveVoices();
        this.countInStartTimeSec = now;
        this.countInStartRemaining = snapshotBefore.countInBeatsRemaining;
        this.scheduleCountInClicks(now, this.countInStartRemaining, this.countInTargetBeat);
      } else {
        const nextLoop = this.config.loop;
        const curVerse = snapshotBefore.verseNumber ?? this.pausedVerseNumber;
        const targetBeat =
          nextLoop && snapshotBefore.beat >= nextLoop.endBeat
            ? nextLoop.startBeat
            : snapshotBefore.beat;
        const beatJumped = Math.abs(targetBeat - snapshotBefore.beat) > 0.05;
        if (tempoWillChange || beatJumped) {
          this.stopActiveVoices();
        }
        this.playStartBeat = targetBeat;
        this.playStartArrangementBeat = this.prepared
          ? findArrangementBeatForVerse(this.prepared.segments, curVerse, targetBeat)
          : targetBeat;
        this.playStartTimeSec = now;
        this.scheduledUnwrappedBeat = 0;
        this.includeInitialSustains = beatJumped;
        this.schedulerTick();
      }
    }

    this.emitState({
      timbre: this.config.timbre,
      tempoScale: this.config.tempoScale,
      effectiveBpm: this.effectiveBpm(),
      countInEnabled: this.config.countInEnabled,
      myPart: this.config.myPart,
      scaffoldMode: this.config.scaffoldMode,
      audibleParts: { ...this.config.audibleParts },
      loop: this.config.loop ? { ...this.config.loop } : null,
      samplesLoaded: this.samplesLoaded,
      samplesUsingSynthFallback: this.samplesUsingSynthFallback,
    });
  }

  /** Switches active verse; if playing, seamlessly moves playback to that verse's segment. */
  setActiveVerse(verseNumber: number): void {
    if (!this.prepared) {
      this.pausedVerseNumber = verseNumber;
      return;
    }
    const seg =
      this.prepared.segments.find((s) => s.verseNumber === verseNumber) ??
      this.prepared.segments[0];
    if (!seg) return;

    this.pausedVerseNumber = seg.verseNumber;
    this.lastEmittedVerseNumber = seg.verseNumber;

    if (this.status === "playing" && this.audioCtx && !this.config.loop) {
      const snap = this.getPlaybackSnapshot();
      const clampedBeat = Math.min(snap.beat, Math.max(0, seg.endBeat - 0.05));
      this.stopActiveVoices();
      this.playStartBeat = clampedBeat;
      this.playStartArrangementBeat = findArrangementBeatForVerse(
        this.prepared.segments,
        seg.verseNumber,
        clampedBeat,
      );
      this.playStartTimeSec = this.audioCtx.currentTime;
      this.scheduledUnwrappedBeat = 0;
      this.includeInitialSustains = clampedBeat > 0;
      this.schedulerTick();
      this.emitSnapshotState();
      return;
    }

    if (this.status === "counting-in") {
      this.countInTargetVerse = seg.verseNumber;
    }

    if (this.pausedBeat >= seg.endBeat) {
      this.pausedBeat = 0;
    }

    this.emitState({
      activeVerseNumber: seg.verseNumber,
      currentBeat: this.pausedBeat,
    });
  }

  async play(fromBeat?: number): Promise<void> {
    if (this.disposed || !this.prepared) return;
    const ctx = await this.ensureReadyAudioContext();
    await this.decodeCachedTimbreIfNeeded(this.config.timbre, ctx);

    const score = this.prepared.score;
    const loop = this.config.loop;
    const resumingPaused =
      fromBeat === undefined && this.status === "paused" && this.pausedBeat < score.total_beats;

    this.stopScheduler();
    this.stopActiveVoices();

    if (resumingPaused && this.pausedCountInRemaining > 0) {
      const now = ctx.currentTime;
      this.status = "counting-in";
      this.countInStartTimeSec = now;
      this.countInStartRemaining = this.pausedCountInRemaining;
      this.scheduleCountInClicks(now, this.pausedCountInRemaining, this.countInTargetBeat);
      this.startScheduler();
      this.emitSnapshotState();
      return;
    }

    if (resumingPaused) {
      const now = ctx.currentTime;
      const resumeBeat =
        loop && (this.pausedBeat < loop.startBeat || this.pausedBeat >= loop.endBeat)
          ? loop.startBeat
          : this.pausedBeat;
      this.status = "playing";
      this.playStartBeat = resumeBeat;
      this.playStartArrangementBeat = findArrangementBeatForVerse(
        this.prepared.segments,
        this.pausedVerseNumber,
        resumeBeat,
      );
      this.playStartTimeSec = now;
      this.scheduledUnwrappedBeat = 0;
      this.includeInitialSustains = true;
      this.schedulerTick();
      this.startScheduler();
      this.emitSnapshotState();
      return;
    }

    // Honor any pre-play seek (`pausedBeat`) instead of silently resetting to beat 0.
    let anchorBeat =
      fromBeat !== undefined
        ? Math.max(0, Math.min(score.total_beats, fromBeat))
        : loop
          ? loop.startBeat
          : this.pausedBeat;
    if (loop && anchorBeat >= loop.endBeat) {
      anchorBeat = loop.startBeat;
    }
    const anchorSeg =
      this.prepared.segments.find((s) => s.verseNumber === this.pausedVerseNumber) ??
      this.prepared.segments[0];
    const segEnd = anchorSeg?.endBeat ?? score.total_beats;
    if (!loop && anchorBeat >= segEnd) {
      anchorBeat = 0;
    }
    if (anchorBeat >= score.total_beats) {
      anchorBeat = loop ? loop.startBeat : 0;
    }

    const anchorVerse = anchorSeg?.verseNumber ?? 1;
    const now = ctx.currentTime;
    if (this.config.countInEnabled) {
      this.status = "counting-in";
      this.countInTargetBeat = anchorBeat;
      this.countInTargetVerse = anchorVerse;
      this.countInStartTimeSec = now;
      this.countInStartRemaining = COUNT_IN_BEATS;
      this.pausedCountInRemaining = COUNT_IN_BEATS;
      this.scheduleCountInClicks(now, COUNT_IN_BEATS, anchorBeat);
      this.startScheduler();
      this.emitSnapshotState();
      return;
    }

    this.status = "playing";
    this.pausedCountInRemaining = 0;
    this.playStartBeat = anchorBeat;
    this.playStartArrangementBeat = findArrangementBeatForVerse(
      this.prepared.segments,
      anchorVerse,
      anchorBeat,
    );
    this.playStartTimeSec = now;
    this.scheduledUnwrappedBeat = 0;
    this.includeInitialSustains = anchorBeat > 0;
    this.schedulerTick();
    this.startScheduler();
    this.emitSnapshotState();
  }

  pause(): void {
    if (this.status !== "playing" && this.status !== "counting-in") return;
    const snap = this.getPlaybackSnapshot();
    this.stopScheduler();
    this.stopActiveVoices();
    if (this.status === "counting-in") {
      this.pausedCountInRemaining = snap.countInBeatsRemaining;
      this.pausedBeat = snap.beat;
    } else {
      this.pausedCountInRemaining = 0;
      this.pausedBeat = snap.beat;
    }
    this.pausedVerseNumber = snap.verseNumber ?? this.pausedVerseNumber;
    this.status = "paused";
    this.emitState({
      status: "paused",
      currentBeat: this.pausedBeat,
      activeVerseNumber: this.pausedVerseNumber,
      countInBeatsRemaining: this.pausedCountInRemaining,
    });
  }

  stop(): void {
    this.stopScheduler();
    this.stopActiveVoices();
    this.status = "stopped";
    this.pausedBeat = 0;
    this.pausedVerseNumber = this.prepared?.segments[0]?.verseNumber ?? 1;
    this.pausedCountInRemaining = 0;
    this.scheduledUnwrappedBeat = 0;
    this.emitState({
      status: "stopped",
      currentBeat: 0,
      activeVerseNumber: this.pausedVerseNumber,
      countInBeatsRemaining: 0,
    });
  }

  seek(beat: number): void {
    if (!this.prepared) return;
    const clamped = Math.max(0, Math.min(this.prepared.score.total_beats, beat));
    const wasActive = this.status === "playing" || this.status === "counting-in";

    // If user seeks into the Amen coda on a non-final verse, switch to the final verse automatically.
    const lastSeg = this.prepared.segments[this.prepared.segments.length - 1];
    if (
      !this.config.loop &&
      lastSeg &&
      this.prepared.amenCodaStartBeat < this.prepared.score.total_beats &&
      clamped >= this.prepared.amenCodaStartBeat
    ) {
      this.pausedVerseNumber = lastSeg.verseNumber;
    }

    this.pausedBeat = clamped;
    this.pausedCountInRemaining = 0;

    if (wasActive && this.audioCtx) {
      this.stopActiveVoices();
      this.status = "playing";
      this.playStartBeat = clamped;
      this.playStartArrangementBeat = findArrangementBeatForVerse(
        this.prepared.segments,
        this.pausedVerseNumber,
        clamped,
      );
      this.playStartTimeSec = this.audioCtx.currentTime;
      this.scheduledUnwrappedBeat = 0;
      this.includeInitialSustains = true;
      this.schedulerTick();
      this.emitSnapshotState();
      return;
    }

    this.emitState({
      currentBeat: clamped,
      activeVerseNumber: this.pausedVerseNumber,
      countInBeatsRemaining: 0,
      activePhraseIndex: findPhraseIndexAtBeat(this.prepared.score, clamped) ?? 0,
    });
  }

  async playStartingPitch(part: PartName, beat?: number): Promise<void> {
    if (this.disposed || !this.prepared) return;
    const ctx = await this.ensureReadyAudioContext();
    await this.decodeCachedTimbreIfNeeded(this.config.timbre, ctx);

    const midi = findStartingMidiForPart(
      notesOf(this.prepared, this.pausedVerseNumber),
      part,
      beat,
    );
    const dest = this.busInput ?? this.masterGain;
    if (midi === null || !dest) return;

    const whenSec = ctx.currentTime + 0.01;
    const result = triggerMusicalNote({
      context: ctx,
      destination: dest,
      bank: this.sampleBank,
      timbre: this.config.timbre,
      midi,
      startTimeSec: whenSec,
      durationSec: 1.15,
      gain: 0.92,
      registerStopHandle: (stopFn) => this.trackStopHandle(stopFn),
    });
    if (!result.usedSynthFallback && !this.samplesLoaded) {
      this.samplesLoaded = true;
      this.samplesUsingSynthFallback = false;
      this.emitState({ samplesLoaded: true, samplesUsingSynthFallback: false });
    }
  }

  /**
   * Plays a soft, warm choral plagal "Amen" cadence (IV -> I, ~1.2s) on the current instrument
   * routed through the sanctuary reverb send. Strictly call after playback stops and mic is off.
   * Safe no-op if the AudioContext is not initialized/unlocked or muted; never throws.
   */
  playVictoryCadence(tonicPc?: number, mode?: string): void {
    try {
      if (this.disposed) return;
      const ctx = this.audioCtx;
      if (ctx?.state !== "running") return;
      if (!this.masterGain || this.masterGain.gain.value <= 0.001) return;
      const allPartsMuted = PART_NAMES.every((part) => !this.config.audibleParts[part]);
      if (allPartsMuted) return;

      const dryDest = this.busInput ?? this.masterGain;
      if (!dryDest) return;
      let dest: AudioNode = dryDest;
      if (this.reverbSendGain) {
        if (!this.cadenceBus) {
          const bus = ctx.createGain();
          bus.gain.setValueAtTime(1, ctx.currentTime);
          bus.connect(dryDest);
          bus.connect(this.reverbSendGain);
          this.cadenceBus = bus;
        }
        dest = this.cadenceBus;
      }

      const rawTonic =
        tonicPc !== undefined && Number.isFinite(tonicPc)
          ? Math.round(tonicPc)
          : (this.prepared?.score.key_tonic_pc ?? 0);
      const tonic = ((rawTonic % 12) + 12) % 12;
      const resolvedMode = (mode ?? this.prepared?.score.mode ?? "major").toLowerCase();
      const isMinor =
        resolvedMode === "minor" || resolvedMode === "aeolian" || resolvedMode === "phrygian";

      // Center tonic in E3..Eb4 (MIDI 52..63) so bass stays >= E2 (40) and soprano <= C5 (72).
      const tonicMidi = 52 + ((tonic - 4 + 12) % 12);
      const ivChord = [tonicMidi - 7, tonicMidi, tonicMidi + (isMinor ? 8 : 9)];
      const iChord = [tonicMidi - 12, tonicMidi, tonicMidi + 4, tonicMidi + 7];

      const t0 = ctx.currentTime + 0.02;
      const rollSec = 0.035;

      for (let idx = 0; idx < ivChord.length; idx++) {
        const midi = ivChord[idx] as number;
        const offset = idx * rollSec;
        triggerMusicalNote({
          context: ctx,
          destination: dest,
          bank: this.sampleBank,
          timbre: this.config.timbre,
          soft: true,
          midi,
          startTimeSec: t0 + offset,
          durationSec: 0.48 - offset,
          gain: idx === ivChord.length - 1 ? 0.35 : 0.3 + idx * 0.02,
          registerStopHandle: (stopFn) => this.trackStopHandle(stopFn),
        });
      }

      const t1 = t0 + 0.48;
      for (let idx = 0; idx < iChord.length; idx++) {
        const midi = iChord[idx] as number;
        const offset = idx * rollSec;
        triggerMusicalNote({
          context: ctx,
          destination: dest,
          bank: this.sampleBank,
          timbre: this.config.timbre,
          soft: true,
          midi,
          startTimeSec: t1 + offset,
          durationSec: 0.72 - offset,
          gain: idx === iChord.length - 1 ? 0.35 : 0.3 + idx * 0.015,
          registerStopHandle: (stopFn) => this.trackStopHandle(stopFn),
        });
      }
    } catch {
      // Safe no-op: victory cadence must never disrupt recap flow.
    }
  }

  /** Uncompensated transport anchor. Older observations belong to the previous seek/tempo. */
  get playbackAnchorSec() {
    return this.status === "playing" ? this.playStartTimeSec : this.countInStartTimeSec;
  }

  getPlaybackSnapshot(out?: PlaybackSnapshot, now = this.currentTime): PlaybackSnapshot {
    const target: PlaybackSnapshot = out ?? {
      status: "stopped",
      beat: 0,
      verseNumber: this.pausedVerseNumber,
      countInBeatsRemaining: 0,
      contextTimeSec: 0,
    };
    const unitsPerBeat = this.unitsPerMusicalBeat();
    const musicalBeatsPerSec = this.effectiveBpm() / 60;
    const scoreUnitsPerSec = musicalBeatsPerSec * unitsPerBeat;
    const totalBeats = this.prepared?.score.total_beats ?? 0;

    if (this.status === "counting-in") {
      const elapsedMusical = Math.max(0, (now - this.countInStartTimeSec) * musicalBeatsPerSec);
      if (elapsedMusical < this.countInStartRemaining) {
        const remaining = this.countInStartRemaining - elapsedMusical;
        target.status = "counting-in";
        target.beat = this.countInTargetBeat - remaining * unitsPerBeat;
        target.verseNumber = this.countInTargetVerse;
        target.countInBeatsRemaining = remaining;
        target.contextTimeSec = now;
        return target;
      }
      const playElapsed = (elapsedMusical - this.countInStartRemaining) * unitsPerBeat;
      target.status = "playing";
      if (this.config.loop || !this.prepared) {
        target.beat = mapPlayElapsedToScoreBeat(
          this.countInTargetBeat,
          playElapsed,
          totalBeats,
          this.config.loop,
        );
        target.verseNumber = this.countInTargetVerse;
      } else {
        const startArr = findArrangementBeatForVerse(
          this.prepared.segments,
          this.countInTargetVerse,
          this.countInTargetBeat,
        );
        const pos = resolveArrangementPosition(
          this.prepared.segments,
          this.prepared.totalArrangementBeats,
          startArr + playElapsed,
          Boolean(this.config.loopSong),
        );
        target.beat = pos.beat;
        target.verseNumber = pos.verseNumber;
      }
      target.countInBeatsRemaining = 0;
      target.contextTimeSec = now;
      return target;
    }

    if (this.status === "playing") {
      const playElapsed = Math.max(0, (now - this.playStartTimeSec) * scoreUnitsPerSec);
      target.status = "playing";
      if (this.config.loop || !this.prepared) {
        target.beat = mapPlayElapsedToScoreBeat(
          this.playStartBeat,
          playElapsed,
          totalBeats,
          this.config.loop,
        );
        target.verseNumber = this.pausedVerseNumber;
      } else {
        const pos = resolveArrangementPosition(
          this.prepared.segments,
          this.prepared.totalArrangementBeats,
          this.playStartArrangementBeat + playElapsed,
          Boolean(this.config.loopSong),
        );
        target.beat = pos.beat;
        target.verseNumber = pos.verseNumber;
      }
      target.countInBeatsRemaining = 0;
      target.contextTimeSec = now;
      return target;
    }

    if (this.status === "paused") {
      target.status = "paused";
      target.beat = this.pausedBeat;
      target.verseNumber = this.pausedVerseNumber;
      target.countInBeatsRemaining = this.pausedCountInRemaining;
      target.contextTimeSec = now;
      return target;
    }

    target.status = "stopped";
    target.beat = this.pausedBeat;
    target.verseNumber = this.pausedVerseNumber;
    target.countInBeatsRemaining = 0;
    target.contextTimeSec = now;
    return target;
  }

  getActiveAccompaniment(
    beat: number,
    out?: AccompanimentReference,
    verse = this.pausedVerseNumber,
  ): AccompanimentReference {
    if (!this.prepared) {
      const target: AccompanimentReference = out ?? {
        activeMidis: [],
        accompanimentGain: 0,
        myPartMidi: null,
        phraseIndex: null,
        msSinceNoteOnset: 0,
      };
      target.activeMidis.length = 0;
      target.accompanimentGain = 0;
      target.myPartMidi = null;
      target.phraseIndex = null;
      target.msSinceNoteOnset = 0;
      return target;
    }
    return computeAccompanimentAtBeat(notesOf(this.prepared, verse), beat, this.config, out);
  }

  getLoopbackStream(): MediaStream | null {
    if (this.loopbackStream) {
      const tracks = this.loopbackStream.getAudioTracks?.() ?? [];
      if (tracks.some((t) => t.readyState !== "ended")) {
        return this.loopbackStream;
      }
    }

    const ctx = this.audioCtx ?? this.tryCreateAudioContextSync();
    if (!ctx || !this.masterGain || typeof ctx.createMediaStreamDestination !== "function") {
      return null;
    }

    const dest = ctx.createMediaStreamDestination();
    this.masterGain.connect(dest);
    this.loopbackDest = dest;
    this.loopbackStream = dest.stream;
    // Keep direct stereo masterGain -> ctx.destination intact (no WebRTC Opus mono degradation).
    return this.loopbackStream;
  }

  onSongEnd(listener: () => void): () => void {
    this.songEndListeners.add(listener);
    return () => {
      this.songEndListeners.delete(listener);
    };
  }

  onStateChange(listener: (state: Partial<StagePlaybackState>) => void): () => void {
    this.stateChangeListeners.add(listener);
    return () => {
      this.stateChangeListeners.delete(listener);
    };
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.stop();
    this.detachVisibilityListener();
    this.teardownLoopback();
    this.songEndListeners.clear();
    this.stateChangeListeners.clear();

    if (this.audioCtx) {
      try {
        this.masterGain?.disconnect();
        this.busInput?.disconnect();
        this.reverbSendGain?.disconnect();
        this.cadenceBus?.disconnect();
        if (this.partGains) {
          for (const part of LINES) {
            this.partGains[part]?.disconnect();
          }
        }
      } catch {
        // Ignore already disconnected nodes.
      }
      if (this.ownsAudioCtx) {
        try {
          await this.audioCtx.close();
        } catch {
          // Ignore already closed contexts.
        }
      }
      this.audioCtx = null;
      this.masterGain = null;
      this.busInput = null;
      this.reverbSendGain = null;
      this.cadenceBus = null;
      this.partGains = null;
    }
  }

  private effectiveBpm(): number {
    const base = this.prepared?.score.default_bpm ?? 90;
    return effectiveMusicalBpm(base, this.config.tempoScale);
  }

  private unitsPerMusicalBeat(): number {
    return scoreUnitsPerBeat(this.prepared?.score);
  }

  private tryCreateAudioContextSync(): AudioContext | null {
    if (this.audioCtx) return this.audioCtx;
    const factory =
      this.deps.createAudioContext ??
      (() => {
        if (
          this.useSharedSingletons &&
          sharedBrowserAudioContext &&
          sharedBrowserAudioContext.state !== "closed"
        ) {
          this.ownsAudioCtx = false;
          return sharedBrowserAudioContext;
        }
        const AudioCtx =
          globalThis.AudioContext ??
          (globalThis as unknown as { webkitAudioContext?: typeof AudioContext })
            .webkitAudioContext;
        if (!AudioCtx) {
          throw new Error("Web Audio API AudioContext is unavailable in this environment");
        }
        const created = new AudioCtx();
        if (this.useSharedSingletons) {
          sharedBrowserAudioContext = created;
          this.ownsAudioCtx = false;
        } else {
          this.ownsAudioCtx = true;
        }
        return created;
      });

    try {
      const ctx = factory();
      const master = ctx.createGain();
      master.gain.setValueAtTime(0.92, ctx.currentTime);
      master.connect(ctx.destination);

      let busInput: AudioNode = master;
      if (typeof ctx.createDynamicsCompressor === "function") {
        const comp = ctx.createDynamicsCompressor();
        // Catches rare peaks only. Its built-in makeup gain (about 2 dB) is part of the level.
        comp.threshold.setValueAtTime(-4, ctx.currentTime);
        comp.knee.setValueAtTime(3, ctx.currentTime);
        comp.ratio.setValueAtTime(12, ctx.currentTime);
        comp.attack.setValueAtTime(0.002, ctx.currentTime);
        comp.release.setValueAtTime(0.12, ctx.currentTime);
        comp.connect(master);
        busInput = comp;
      }

      let reverbSend: GainNode | null = null;
      if (typeof ctx.createConvolver === "function") {
        const impulse = buildSanctuaryImpulse(ctx);
        if (impulse) {
          reverbSend = ctx.createGain();
          reverbSend.gain.setValueAtTime(REVERB_SEND[this.config.timbre], ctx.currentTime);
          const hpf = ctx.createBiquadFilter();
          hpf.type = "highpass";
          hpf.frequency.setValueAtTime(180, ctx.currentTime);
          const convolver = ctx.createConvolver();
          convolver.buffer = impulse;
          reverbSend.connect(hpf);
          hpf.connect(convolver);
          convolver.connect(busInput);
        }
      }

      const partGains = {} as Record<Line, GainNode>;
      for (const part of LINES) {
        const node = ctx.createGain();
        node.gain.setValueAtTime(VOICE_GAIN * computePartGain(part, this.config), ctx.currentTime);
        node.connect(busInput);
        if (reverbSend) {
          node.connect(reverbSend);
        }
        partGains[part] = node;
      }

      this.audioCtx = ctx;
      this.masterGain = master;
      this.busInput = busInput;
      this.reverbSendGain = reverbSend;
      this.partGains = partGains;
      return ctx;
    } catch {
      return null;
    }
  }

  private async ensureReadyAudioContext(): Promise<AudioContext> {
    const ctx = this.tryCreateAudioContextSync();
    if (!ctx) {
      throw new Error("Failed to initialize Web Audio AudioContext");
    }
    if (ctx.state !== "running") {
      await ctx.resume();
    }
    return ctx;
  }

  private async decodeCachedTimbreIfNeeded(timbre: TimbreId, ctx: AudioContext): Promise<void> {
    if (!this.sampleBank.hasDecodedSamples(timbre)) {
      await Promise.race([
        this.sampleBank.settled,
        new Promise((resolve) => setTimeout(resolve, SAMPLE_WAIT_MS)),
      ]);
    }
    const ready = await this.sampleBank.decodeCachedBytes(timbre, ctx);
    if (ready && !this.samplesLoaded) {
      this.samplesLoaded = true;
      this.samplesUsingSynthFallback = false;
      this.emitState({ samplesLoaded: true, samplesUsingSynthFallback: false });
    }
  }

  private applyPartGainsSmoothly(): void {
    if (!this.audioCtx || !this.partGains) return;
    const now = this.audioCtx.currentTime;
    for (const part of LINES) {
      const node = this.partGains[part];
      const target = VOICE_GAIN * computePartGain(part, this.config);
      node.gain.setTargetAtTime(target, now, 0.015);
    }
  }

  private scheduleCountInClicks(
    startTimeSec: number,
    remainingBeats: number,
    targetBeat: number,
  ): void {
    if (!this.audioCtx || !this.masterGain || !this.prepared) return;
    const bpm = this.effectiveBpm();
    if (bpm <= 0) return;
    const score = this.prepared.score;
    const secPerBeat = 60 / bpm;
    const unitsPerBeat = this.unitsPerMusicalBeat();
    const cues = computeCountInCues(
      targetBeat,
      score.beats_per_measure,
      score.pickup_beats,
      COUNT_IN_BEATS,
      unitsPerBeat,
    );
    const elapsedAlready = COUNT_IN_BEATS - remainingBeats;
    const cueDest = this.busInput ?? this.masterGain;

    for (const cue of cues) {
      const waitBeats = cue.offsetFromStart - elapsedAlready;
      if (waitBeats < -0.05) continue;
      const whenSec = startTimeSec + Math.max(0, waitBeats) * secPerBeat;
      triggerCountInClick(this.audioCtx, this.masterGain, whenSec, cue.accented, (fn) =>
        this.trackStopHandle(fn),
      );

      if (cue.playTonicCue) {
        const startMidi = findStartingMidiForPart(
          notesOf(this.prepared, this.countInTargetVerse),
          this.config.myPart,
          targetBeat,
        );
        const tonicMidi = computeTonicCueMidi(score, startMidi);
        triggerMusicalNote({
          context: this.audioCtx,
          destination: cueDest,
          bank: this.sampleBank,
          timbre: this.config.timbre,
          soft: true,
          midi: tonicMidi,
          startTimeSec: whenSec,
          durationSec: Math.min(1.4, secPerBeat * 1.8),
          gain: 0.28,
          registerStopHandle: (fn) => this.trackStopHandle(fn),
        });
        if (startMidi !== null && startMidi !== tonicMidi) {
          triggerMusicalNote({
            context: this.audioCtx,
            destination: cueDest,
            bank: this.sampleBank,
            timbre: this.config.timbre,
            soft: true,
            midi: startMidi,
            startTimeSec: whenSec,
            durationSec: Math.min(1.4, secPerBeat * 1.8),
            gain: 0.24,
            registerStopHandle: (fn) => this.trackStopHandle(fn),
          });
        }
      }
    }
  }

  private startScheduler(): void {
    this.stopScheduler();
    this.schedulerTimer = setInterval(() => {
      this.schedulerTick();
    }, SCHEDULER_INTERVAL_MS);
  }

  private stopScheduler(): void {
    if (this.schedulerTimer !== null) {
      clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
  }

  private schedulerTick(): void {
    if (!this.audioCtx || !this.prepared || !this.partGains) return;
    const now = this.audioCtx.currentTime;
    const bpm = this.effectiveBpm();
    if (bpm <= 0) return;
    const unitsPerBeat = this.unitsPerMusicalBeat();
    const musicalBeatsPerSec = bpm / 60;
    const secPerMusicalBeat = 1 / musicalBeatsPerSec;
    const beatsPerSec = musicalBeatsPerSec * unitsPerBeat;
    const secPerBeat = 1 / beatsPerSec;

    if (this.status === "counting-in") {
      const countInEndSec =
        this.countInStartTimeSec + this.countInStartRemaining * secPerMusicalBeat;
      if (now + LOOKAHEAD_SEC < countInEndSec) {
        return;
      }
      this.status = "playing";
      this.pausedCountInRemaining = 0;
      this.pausedVerseNumber = this.countInTargetVerse;
      this.playStartBeat = this.countInTargetBeat;
      this.playStartArrangementBeat = findArrangementBeatForVerse(
        this.prepared.segments,
        this.countInTargetVerse,
        this.countInTargetBeat,
      );
      this.playStartTimeSec = countInEndSec;
      this.scheduledUnwrappedBeat = 0;
      this.includeInitialSustains = this.countInTargetBeat > 0;
      this.emitState({
        status: "playing",
        currentBeat: this.countInTargetBeat,
        activeVerseNumber: this.countInTargetVerse,
        countInBeatsRemaining: 0,
      });
    }

    if (this.status !== "playing") return;

    const currentUnwrapped = Math.max(0, (now - this.playStartTimeSec) * beatsPerSec);
    const horizonUnwrapped = currentUnwrapped + LOOKAHEAD_SEC * beatsPerSec;
    const loop = this.config.loop;
    const loopSong = Boolean(this.config.loopSong);

    if (!loop && !loopSong) {
      const maxUnwrapped = Math.max(
        0,
        this.prepared.totalArrangementBeats - this.playStartArrangementBeat,
      );
      if (currentUnwrapped >= maxUnwrapped) {
        this.finishPlayback();
        return;
      }
    }

    if (horizonUnwrapped > this.scheduledUnwrappedBeat) {
      const slices = loop
        ? collectScheduledSlices({
            prepared: notesOf(this.prepared, this.pausedVerseNumber),
            playStartBeat: this.playStartBeat,
            windowStartUnwrapped: this.scheduledUnwrappedBeat,
            windowEndUnwrapped: horizonUnwrapped,
            loop,
            includeInitialSustains: this.includeInitialSustains,
          })
        : collectArrangementSlices({
            prepared: this.prepared,
            startArrangementBeat: this.playStartArrangementBeat,
            windowStartUnwrapped: this.scheduledUnwrappedBeat,
            windowEndUnwrapped: horizonUnwrapped,
            loopSong,
            includeInitialSustains: this.includeInitialSustains,
          });
      this.includeInitialSustains = false;

      let usedSynth = false;
      for (const slice of strikeOnce(slices, this.config)) {
        const endBeat = slice.scoreStartBeat + slice.durationBeat;
        const touch = touchNote({
          score: slice.from.score,
          timbre: this.config.timbre,
          part: slice.part,
          lead: leadPart(this.config),
          midi: slice.midi,
          beat: slice.scoreStartBeat,
          durationBeat: slice.durationBeat,
          performedBeat: this.playStartArrangementBeat + slice.unwrappedStartBeat,
          next: slice.from.parts[slice.part].find(
            (n) => n.triggerAudio && Math.abs(n.startBeat - endBeat) <= BEAT_TOLERANCE,
          )?.note,
          secPerBeat,
        });
        const startSec =
          this.playStartTimeSec + slice.unwrappedStartBeat * secPerBeat + touch.onsetSec;
        const durationSec = slice.durationBeat * secPerBeat - touch.gapSec;
        const partDest = this.partGains[slice.part];
        const res = triggerMusicalNote({
          context: this.audioCtx,
          destination: partDest,
          bank: this.sampleBank,
          timbre: this.config.timbre,
          midi: slice.midi,
          soft: touch.soft,
          startTimeSec: Math.max(now, startSec),
          durationSec,
          gain: touch.gain,
          registerStopHandle: (fn) => this.trackStopHandle(fn),
        });
        if (res.usedSynthFallback) {
          usedSynth = true;
        }
      }

      if (usedSynth !== this.samplesUsingSynthFallback) {
        this.samplesUsingSynthFallback = usedSynth;
        this.emitState({ samplesUsingSynthFallback: usedSynth });
      }
      this.scheduledUnwrappedBeat = horizonUnwrapped;
    }

    let currentScoreBeat: number;
    let currentVerse = this.pausedVerseNumber;
    if (loop) {
      currentScoreBeat = mapPlayElapsedToScoreBeat(
        this.playStartBeat,
        currentUnwrapped,
        this.prepared.score.total_beats,
        loop,
      );
    } else {
      const pos = resolveArrangementPosition(
        this.prepared.segments,
        this.prepared.totalArrangementBeats,
        this.playStartArrangementBeat + currentUnwrapped,
        loopSong,
      );
      currentScoreBeat = pos.beat;
      currentVerse = pos.verseNumber;
    }

    const phraseIdx = findPhraseIndexAtBeat(this.prepared.score, currentScoreBeat);
    const verseChanged = currentVerse !== this.lastEmittedVerseNumber;
    const phraseChanged = phraseIdx !== null && phraseIdx !== this.lastEmittedPhraseIndex;
    if (verseChanged || phraseChanged) {
      if (verseChanged) {
        this.lastEmittedVerseNumber = currentVerse;
        this.pausedVerseNumber = currentVerse;
      }
      if (phraseChanged && phraseIdx !== null) {
        this.lastEmittedPhraseIndex = phraseIdx;
      }
      this.emitState({
        ...(verseChanged ? { activeVerseNumber: currentVerse } : {}),
        ...(phraseChanged && phraseIdx !== null ? { activePhraseIndex: phraseIdx } : {}),
      });
    }
  }

  private finishPlayback(): void {
    // The last chord's releases are still ringing and stop by themselves.
    this.stopScheduler();
    this.status = "stopped";
    this.pausedBeat = 0;
    this.pausedVerseNumber = this.prepared?.segments[0]?.verseNumber ?? 1;
    this.pausedCountInRemaining = 0;
    this.emitState({
      status: "stopped",
      currentBeat: 0,
      activeVerseNumber: this.pausedVerseNumber,
      countInBeatsRemaining: 0,
    });
    for (const listener of this.songEndListeners) {
      listener();
    }
  }

  private trackStopHandle(stopFn: () => void): () => void {
    this.activeStops.add(stopFn);
    return () => {
      this.activeStops.delete(stopFn);
    };
  }

  private stopActiveVoices(): void {
    for (const stopFn of this.activeStops) {
      stopFn();
    }
    this.activeStops.clear();
  }

  private emitSnapshotState(): void {
    const snap = this.getPlaybackSnapshot();
    const activePhraseIndex = this.prepared
      ? (findPhraseIndexAtBeat(this.prepared.score, Math.max(0, snap.beat)) ?? 0)
      : 0;
    this.lastEmittedPhraseIndex = activePhraseIndex;
    this.lastEmittedVerseNumber = snap.verseNumber ?? this.pausedVerseNumber;
    this.emitState({
      status: snap.status,
      currentBeat: snap.beat,
      activeVerseNumber: this.lastEmittedVerseNumber,
      countInBeatsRemaining: snap.countInBeatsRemaining,
      activePhraseIndex,
    });
  }

  private emitState(patch: Partial<StagePlaybackState>): void {
    for (const listener of this.stateChangeListeners) {
      listener(patch);
    }
  }

  private attachVisibilityListener(): void {
    const target =
      this.deps.visibilityTarget !== undefined
        ? this.deps.visibilityTarget
        : typeof document !== "undefined"
          ? document
          : null;
    if (!target) return;

    this.visibilityListener = () => {
      if (target.visibilityState === "hidden") {
        this.pause();
      }
    };
    target.addEventListener("visibilitychange", this.visibilityListener);
  }

  private detachVisibilityListener(): void {
    const target =
      this.deps.visibilityTarget !== undefined
        ? this.deps.visibilityTarget
        : typeof document !== "undefined"
          ? document
          : null;
    if (target && this.visibilityListener) {
      target.removeEventListener("visibilitychange", this.visibilityListener);
    }
    this.visibilityListener = null;
  }

  private teardownLoopback(): void {
    if (this.loopbackDest && this.masterGain) {
      try {
        this.masterGain.disconnect(this.loopbackDest);
      } catch {
        // Ignore already disconnected destination.
      }
    }
    this.loopbackDest = null;
    this.loopbackStream = null;
  }
}
