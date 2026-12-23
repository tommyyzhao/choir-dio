import {
  getPartNotes,
  type NoteEvent,
  type PartName,
  type ScaleMode,
  type SongScore,
  scoreForVerse,
  type VerseLyrics,
} from "../../../src/shared/baml.js";
import { barStartBeat, syllableLabel } from "../../../src/shared/player-contracts.js";

export type NotationMode = "thumbnail" | "full";
export type NotationLayout = "part" | "grand";
export type ClefKind = "treble" | "treble8" | "bass";
export type AccidentalKind = "sharp" | "flat" | "natural";
export type RhythmBase = "whole" | "half" | "quarter" | "eighth" | "sixteenth";

export interface EngraveOptions {
  mode: NotationMode;
  myPart: PartName;
  layout?: NotationLayout;
  activeVerseNumber?: number;
  activeVerseOnly?: boolean;
  maxBeats?: number;
  systemWidth?: number;
  repeatEnd?: boolean;
}

export interface KeySignatureSpec {
  /** Signed count: +1..+7 sharps, -1..-7 flats, 0 = C major / A minor */
  fifths: number;
  symbol: "sharp" | "flat" | "none";
  /** Diatonic letter alterations (-1 flat, 0 natural, +1 sharp) indexed C=0..B=6 */
  letterAlterations: readonly [number, number, number, number, number, number, number];
  /** Diatonic steps on Treble staff for key signature glyphs */
  trebleSteps: readonly number[];
  /** Diatonic steps on Bass staff for key signature glyphs */
  bassSteps: readonly number[];
  label: string;
}

interface Anchor {
  beat: number;
  x: number;
}

export interface EngravedMeasure {
  measureNumber: number;
  isPickup: boolean;
  startBeat: number;
  endBeat: number;
  x0: number;
  contentX0: number;
  contentX1: number;
  x1: number;
  /** Where each sung beat lands, first to last beat of the bar. Not even: words need their room. */
  anchors: readonly Anchor[];
  showBarlineAfter: boolean;
  isFinal: boolean;
  isRepeatEnd: boolean;
}

export interface EngravedStaff {
  id: "upper" | "lower" | "single";
  clef: ClefKind;
  bottomStep: number;
  bottomY: number;
  topY: number;
  lineYs: readonly [number, number, number, number, number];
}

export interface EngravedNote {
  id: string;
  part: PartName;
  staffId: "upper" | "lower" | "single";
  isMyPart: boolean;
  startBeat: number;
  durationBeat: number;
  endBeat: number;
  midi: number;
  diatonicStep: number;
  accidental: AccidentalKind | null;
  rhythm: RhythmBase;
  dotted: boolean;
  stemUp: boolean;
  x: number;
  y: number;
  stemX: number;
  stemY1: number;
  stemY2: number;
  beamed: boolean;
  flagCount: 0 | 1 | 2;
  ledgerYs: readonly number[];
  articulated: boolean;
  /** Another voice draws this notehead; this one adds only its stem. */
  sharesHead?: boolean;
}

export interface EngravedRest {
  staffId: "upper" | "lower" | "single";
  rhythm: "whole" | "half" | "quarter" | "eighth";
  x: number;
  y: number;
}

export interface EngravedBeam {
  staffId: "upper" | "lower" | "single";
  part: PartName;
  isMyPart: boolean;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  beamCount: 1 | 2;
  stemUpdates: readonly { noteId: string; stemY2: number }[];
}

export interface EngravedTie {
  part: PartName;
  isMyPart: boolean;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  above: boolean;
}

export interface EngravedLyric {
  text: string;
  verseNumber: number;
  isActiveVerse: boolean;
  isVerseNumber?: boolean;
  startBeat: number;
  endBeat: number;
  x: number;
  y: number;
}

/** The word of a stacked verse at a point under the staves (the first word for a verse number). */
export function lyricAt(sys: EngravedSystem, x: number, y: number): EngravedLyric | null {
  let best: EngravedLyric | null = null;
  for (const lyric of sys.lyrics) {
    // Text hangs from its baseline and lines are 13.5 apart.
    if (lyric.isVerseNumber || Math.abs(y - (lyric.y - 4)) > 6.8) continue;
    if (!best || Math.abs(lyric.x - x) < Math.abs(best.x - x)) best = lyric;
  }
  return best;
}

export interface EngravedSystem {
  index: number;
  y: number;
  height: number;
  startBeat: number;
  endBeat: number;
  leftX: number;
  rightX: number;
  clefX: number;
  keySigX: number;
  keySigWidth: number;
  timeSigX: number;
  showTimeSig: boolean;
  measures: EngravedMeasure[];
  staves: EngravedStaff[];
  notes: EngravedNote[];
  rests: EngravedRest[];
  beams: EngravedBeam[];
  ties: EngravedTie[];
  lyrics: EngravedLyric[];
  phraseLabels: readonly { label: string; x: number; y: number }[];
}

export interface PlayheadPosition {
  systemIndex: number;
  x: number;
  topY: number;
  bottomY: number;
}

export interface EngravedSheet {
  width: number;
  height: number;
  mode: NotationMode;
  layout: NotationLayout;
  myPart: PartName;
  keySig: KeySignatureSpec;
  beatsPerMeasure: number;
  beatUnit: number;
  stepGap: number;
  systems: EngravedSystem[];
  beatToPosition: (beat: number) => PlayheadPosition | null;
  hitTestBeat: (systemIndex: number, localX: number) => number | null;
}

const STEP_GAP_FULL = 4.2;
const STEP_GAP_THUMB = 3.5;

const NATURAL_LETTER_PC = [0, 2, 4, 5, 7, 9, 11] as const;
const SHARP_ORDER_LETTERS = [3, 0, 4, 1, 5, 2, 6] as const; // F C G D A E B
const FLAT_ORDER_LETTERS = [6, 2, 5, 1, 4, 0, 3] as const; // B E A D G C F

// Treble staff key signature diatonic steps (E4=37..F5=45)
const TREBLE_SHARP_STEPS = [45, 42, 46, 43, 40, 44, 41] as const; // F5, C5, G5, D5, A4, E5, B4
const TREBLE_FLAT_STEPS = [41, 44, 40, 43, 39, 42, 38] as const; // B4, E5, A4, D5, G4, C5, F4
// Bass staff key signature diatonic steps (G2=25..A3=33)
const BASS_SHARP_STEPS = [31, 28, 32, 29, 26, 30, 27] as const; // F3, C3, G3, D3, A2, E3, B2
const BASS_FLAT_STEPS = [27, 30, 26, 29, 25, 28, 24] as const; // B2, E3, A2, D3, G2, C3, F2

const MAJOR_TO_FIFTHS: Record<number, number> = {
  0: 0, // C
  7: 1, // G
  2: 2, // D
  9: 3, // A
  4: 4, // E
  11: 5, // B
  6: 6, // F#
  5: -1, // F
  10: -2, // Bb
  3: -3, // Eb
  8: -4, // Ab
  1: -5, // Db
};

const KEY_LABELS_FIFTHS: Record<number, string> = {
  [-5]: "5♭",
  [-4]: "4♭",
  [-3]: "3♭",
  [-2]: "2♭",
  [-1]: "1♭",
  0: "0",
  1: "1♯",
  2: "2♯",
  3: "3♯",
  4: "4♯",
  5: "5♯",
  6: "6♯",
};

const MODE_TO_RELATIVE_MAJOR_SHIFT: Record<ScaleMode, number> = {
  major: 0,
  minor: 3,
  aeolian: 3,
  dorian: 10,
  phrygian: 8,
  lydian: 5,
  mixolydian: 7,
};

interface SpelledPitch {
  diatonicStep: number;
  alter: number; // -1, 0, +1
}

export function resolveKeySignature(tonicPc: number, mode: ScaleMode): KeySignatureSpec {
  const normTonic = ((tonicPc % 12) + 12) % 12;
  const shift = MODE_TO_RELATIVE_MAJOR_SHIFT[mode] ?? 0;
  const relMajorPc = (normTonic + shift) % 12;
  const fifths = MAJOR_TO_FIFTHS[relMajorPc] ?? 0;

  const alts: [number, number, number, number, number, number, number] = [0, 0, 0, 0, 0, 0, 0];
  if (fifths > 0) {
    for (let i = 0; i < fifths; i++) {
      const letter = SHARP_ORDER_LETTERS[i];
      if (letter !== undefined) alts[letter] = 1;
    }
  } else if (fifths < 0) {
    for (let i = 0; i < -fifths; i++) {
      const letter = FLAT_ORDER_LETTERS[i];
      if (letter !== undefined) alts[letter] = -1;
    }
  }

  return {
    fifths,
    symbol: fifths > 0 ? "sharp" : fifths < 0 ? "flat" : "none",
    letterAlterations: alts,
    trebleSteps:
      fifths > 0
        ? TREBLE_SHARP_STEPS.slice(0, fifths)
        : fifths < 0
          ? TREBLE_FLAT_STEPS.slice(0, -fifths)
          : [],
    bassSteps:
      fifths > 0
        ? BASS_SHARP_STEPS.slice(0, fifths)
        : fifths < 0
          ? BASS_FLAT_STEPS.slice(0, -fifths)
          : [],
    label: KEY_LABELS_FIFTHS[fifths] ?? "0",
  };
}

function spellMidiForStaff(
  midi: number,
  keySig: KeySignatureSpec,
  octaveShiftLetters: number,
): SpelledPitch {
  const rounded = Math.round(midi);
  const pc = ((rounded % 12) + 12) % 12;

  // 1. Prefer exact diatonic spelling inside the key signature.
  for (let letter = 0; letter < 7; letter++) {
    const naturalPc = NATURAL_LETTER_PC[letter] ?? 0;
    const alter = keySig.letterAlterations[letter] ?? 0;
    const candidatePc = (naturalPc + alter + 12) % 12;
    if (candidatePc === pc) {
      const rawNaturalMidiC = rounded - alter;
      const octave = Math.floor(rawNaturalMidiC / 12) - 1;
      return {
        diatonicStep: (octave + 1) * 7 + letter + octaveShiftLetters,
        alter,
      };
    }
  }

  // 2. Chromatic spelling: bias toward flats in flat keys, sharps otherwise.
  const preferFlats = keySig.fifths < 0;
  for (let letter = 0; letter < 7; letter++) {
    const naturalPc = NATURAL_LETTER_PC[letter] ?? 0;
    if (naturalPc === pc) {
      const octave = Math.floor(rounded / 12) - 1;
      return {
        diatonicStep: (octave + 1) * 7 + letter + octaveShiftLetters,
        alter: 0,
      };
    }
  }

  const alterChoice = preferFlats ? -1 : 1;
  for (let letter = 0; letter < 7; letter++) {
    const naturalPc = NATURAL_LETTER_PC[letter] ?? 0;
    if ((naturalPc + alterChoice + 12) % 12 === pc) {
      const octave = Math.floor((rounded - alterChoice) / 12) - 1;
      return {
        diatonicStep: (octave + 1) * 7 + letter + octaveShiftLetters,
        alter: alterChoice,
      };
    }
  }

  const octave = Math.floor(rounded / 12) - 1;
  return { diatonicStep: (octave + 1) * 7 + octaveShiftLetters, alter: 0 };
}

function classifyRhythm(
  durationBeat: number,
  beatUnit: number,
): { rhythm: RhythmBase; dotted: boolean; flagCount: 0 | 1 | 2 } {
  const quartersPerBeat = beatUnit > 0 ? 4 / beatUnit : 1;
  const q = durationBeat * quartersPerBeat;
  if (q >= 3.75) {
    return { rhythm: "whole", dotted: q >= 5.5, flagCount: 0 };
  }
  if (q >= 2.75) {
    return { rhythm: "half", dotted: true, flagCount: 0 };
  }
  if (q >= 1.75) {
    return { rhythm: "half", dotted: false, flagCount: 0 };
  }
  if (q >= 1.35) {
    return { rhythm: "quarter", dotted: true, flagCount: 0 };
  }
  if (q >= 0.82) {
    return { rhythm: "quarter", dotted: false, flagCount: 0 };
  }
  if (q >= 0.65) {
    return { rhythm: "eighth", dotted: true, flagCount: 1 };
  }
  if (q >= 0.38) {
    return { rhythm: "eighth", dotted: false, flagCount: 1 };
  }
  return { rhythm: "sixteenth", dotted: false, flagCount: 2 };
}

export function clefForPart(
  part: PartName,
  layout: NotationLayout,
): {
  clef: ClefKind;
  staffId: "upper" | "lower" | "single";
  bottomStep: number;
  octaveShiftLetters: number;
} {
  if (layout === "grand") {
    if (part === "Soprano" || part === "Alto") {
      return { clef: "treble", staffId: "upper", bottomStep: 37, octaveShiftLetters: 0 };
    }
    return { clef: "bass", staffId: "lower", bottomStep: 25, octaveShiftLetters: 0 };
  }
  switch (part) {
    case "Soprano":
    case "Alto":
      return { clef: "treble", staffId: "single", bottomStep: 37, octaveShiftLetters: 0 };
    case "Tenor":
      // Treble 8vb keeps Tenor lines crisp right inside the 5-line treble staff.
      return { clef: "treble8", staffId: "single", bottomStep: 37, octaveShiftLetters: 7 };
    case "Bass":
      return { clef: "bass", staffId: "single", bottomStep: 25, octaveShiftLetters: 0 };
  }
}

function stepToY(step: number, bottomStep: number, bottomY: number, stepGap: number): number {
  return bottomY - (step - bottomStep) * stepGap;
}

function computeLedgerYs(
  step: number,
  bottomStep: number,
  bottomY: number,
  stepGap: number,
): number[] {
  const topStep = bottomStep + 8;
  const ys: number[] = [];
  if (step <= bottomStep - 2) {
    for (let s = bottomStep - 2; s >= step; s -= 2) {
      ys.push(stepToY(s, bottomStep, bottomY, stepGap));
    }
  } else if (step >= topStep + 2) {
    for (let s = topStep + 2; s <= step; s += 2) {
      ys.push(stepToY(s, bottomStep, bottomY, stepGap));
    }
  }
  return ys;
}

interface MeasureWindow {
  measureNumber: number;
  isPickup: boolean;
  startBeat: number;
  endBeat: number;
}

function buildMeasures(score: SongScore, maxBeats?: number): MeasureWindow[] {
  const pickup = Math.max(0, score.pickup_beats);
  const totalLimit =
    maxBeats !== undefined ? Math.min(score.total_beats, maxBeats) : score.total_beats;
  const list: MeasureWindow[] = [];

  if (pickup > 0.001) {
    const end = Math.min(pickup, totalLimit);
    if (end > 0.001) {
      list.push({
        measureNumber: 0,
        isPickup: true,
        startBeat: 0,
        endBeat: end,
      });
    }
  }

  let cursor = pickup;
  let measureNum = 1;
  while (cursor < totalLimit - 0.001) {
    const end = Math.min(barStartBeat(score, measureNum), totalLimit);
    list.push({
      measureNumber: measureNum,
      isPickup: false,
      startBeat: cursor,
      endBeat: end,
    });
    cursor = end;
    measureNum += 1;
  }

  return list;
}

/** Rough width of a syllable at 12 px bold, so words can be spaced without a canvas. */
function syllableWidth(text: string): number {
  let width = 0;
  for (const c of text) {
    if (/[ijlI.,;:!'’]/.test(c)) width += 4;
    else if (/[frt-]/.test(c)) width += 5.5;
    else if (/[mwMW—]/.test(c)) width += 11.5;
    else width += /[A-Z]/.test(c) ? 9 : 7.8;
  }
  return width;
}

interface BarSpacing {
  contentX0: number;
  contentX1: number;
  anchors: readonly Anchor[];
}

/**
 * Moves the beats of one line just far enough apart that no two syllables touch, starting from
 * even spacing. Returns null when the words need more than the line has.
 */
function spaceLine(
  bars: readonly (MeasureWindow & BarSpacing)[],
  verses: readonly VerseLyrics[],
  squeeze: number,
): BarSpacing[] | null {
  const first = bars[0];
  const last = bars[bars.length - 1];
  if (!first || !last) return [];
  const minX = first.contentX0;
  const maxX = last.contentX1;

  const nodes: { beat: number; even: number; bar: number; x: number; max: number }[] = [];
  const sung = verses.map((v) =>
    v.syllables.filter(
      (s) => s.start_beat >= first.startBeat - 0.001 && s.start_beat < last.endBeat - 0.001,
    ),
  );
  const beats = [...new Set(sung.flat().map((s) => s.start_beat))];
  for (const [bar, b] of bars.entries()) {
    const inside = beats.filter((x) => x > b.startBeat + 0.001 && x < b.endBeat - 0.001);
    for (const beat of [b.startBeat, ...inside.sort((a, c) => a - c), b.endBeat]) {
      const t = (beat - b.startBeat) / Math.max(0.001, b.endBeat - b.startBeat);
      const even = b.contentX0 + t * (b.contentX1 - b.contentX0);
      nodes.push({ beat, even, bar, x: even, max: maxX });
    }
  }

  // links[j]: how far node j must stay to the right of earlier nodes.
  const links: [from: number, room: number][][] = nodes.map((n, j) => {
    const prev = nodes[j - 1];
    if (!prev) return [];
    const gap = n.even - prev.even;
    return [[j - 1, (n.bar === prev.bar ? Math.min(gap, 9) : gap) * squeeze]];
  });
  for (const line of sung) {
    let from = -1;
    let half = 0;
    let gap = 0;
    for (const syl of line) {
      const at = nodes.findIndex(
        (n, i) => Math.abs(n.beat - syl.start_beat) < 0.001 && nodes[i + 1]?.bar === n.bar,
      );
      const width = syllableWidth(syllableLabel(syl)) / 2;
      if (from >= 0) links[at]?.push([from, (half + gap + width) * squeeze]);
      from = at;
      half = width;
      gap = syl.hyphen_next ? 1 : 4;
    }
    const end = nodes[from];
    if (end) end.max = Math.min(end.max, maxX + 20 - half);
  }

  for (let j = nodes.length - 1; j >= 0; j--) {
    for (const [from, room] of links[j] ?? []) {
      const node = nodes[from];
      if (node) node.max = Math.min(node.max, (nodes[j]?.max ?? maxX) - room);
    }
  }
  if ((nodes[0]?.max ?? minX) < minX - 0.01) return null;
  for (const [j, n] of nodes.entries()) {
    for (const [from, room] of links[j] ?? []) n.x = Math.max(n.x, (nodes[from]?.x ?? 0) + room);
    n.x = Math.min(n.x, n.max);
  }

  return bars.map((_, bar) => {
    const anchors = nodes.filter((n) => n.bar === bar).map(({ beat, x }) => ({ beat, x }));
    return {
      contentX0: anchors[0]?.x ?? minX,
      contentX1: anchors[anchors.length - 1]?.x ?? maxX,
      anchors,
    };
  });
}

function interpolate(
  anchors: readonly Anchor[],
  from: keyof Anchor,
  to: keyof Anchor,
  value: number,
): number {
  let i = 1;
  while (i < anchors.length - 1 && value > (anchors[i]?.[from] ?? 0)) i++;
  const a = anchors[i - 1];
  const b = anchors[i];
  if (!a || !b) return a?.[to] ?? 0;
  const t = (value - a[from]) / Math.max(0.001, b[from] - a[from]);
  return a[to] + Math.max(0, Math.min(1, t)) * (b[to] - a[to]);
}

export const beatToX = (bar: Pick<EngravedMeasure, "anchors">, beat: number) =>
  interpolate(bar.anchors, "beat", "x", beat);

const SYLLABLE_ROOM_PX = 38;

/** Smallest gap in beats between sung syllables of a bar (one beat when it has none). */
function closestSyllables(score: SongScore, bar: MeasureWindow): number {
  let gap = 1;
  for (const { syllables } of score.verses) {
    for (const [i, syl] of syllables.entries()) {
      const next = syllables[i + 1];
      if (next && syl.start_beat >= bar.startBeat - 0.001 && syl.start_beat < bar.endBeat - 0.001) {
        gap = Math.min(gap, next.start_beat - syl.start_beat);
      }
    }
  }
  return Math.max(0.25, gap);
}

function buildAllVersesLyrics(score: SongScore): VerseLyrics[] {
  if (!score.lyrics_enabled || score.verses.length === 0) return [];
  return [...score.verses].sort((a, b) => a.verse_number - b.verse_number);
}

/**
 * Joins opening verse syllables cleanly into human-readable lines for Verse 1 / Verse 2 pills.
 */
export function formatVersePreview(verse: VerseLyrics, maxWords = 5): string {
  const parts: string[] = [];
  let words = 0;
  for (let i = 0; i < verse.syllables.length; i++) {
    const syl = verse.syllables[i];
    if (!syl) continue;
    const prevHyphen = i > 0 ? verse.syllables[i - 1]?.hyphen_next === true : false;
    if (!prevHyphen && words >= maxWords) {
      return `${parts.join("")}…`;
    }
    if (parts.length > 0 && !prevHyphen) {
      parts.push(" ");
    }
    parts.push(syl.text);
    if (!syl.hyphen_next) {
      words += 1;
    }
  }
  return parts.join("");
}

const STAFF_PAIRS: readonly (readonly [PartName, PartName])[] = [
  ["Soprano", "Alto"],
  ["Tenor", "Bass"],
];

const sameNotes = (a: readonly NoteEvent[], b: readonly NoteEvent[]): boolean =>
  a.length === b.length &&
  a.every((n, i) => {
    const other = b[i];
    return (
      n.midi === other?.midi &&
      n.start_beat === other.start_beat &&
      n.duration_beat === other.duration_beat
    );
  });

const headKind = (rhythm: RhythmBase): "whole" | "hollow" | "solid" =>
  rhythm === "whole" ? "whole" : rhythm === "half" ? "hollow" : "solid";

/**
 * Deep standard notation SVG engraver converting SongScore + active voice part into
 * crisp single-part or grand-staff vector engraving with synchronized beat/coordinate mapping.
 */
export function engraveSheetMusic(song: SongScore, options: EngraveOptions): EngravedSheet {
  const score = scoreForVerse(song, options.activeVerseNumber ?? song.verses[0]?.verse_number);
  const mode = options.mode;
  const layout: NotationLayout = mode === "thumbnail" ? "part" : (options.layout ?? "grand");
  const myPart = options.myPart;
  const stepGap = mode === "thumbnail" ? STEP_GAP_THUMB : STEP_GAP_FULL;
  const staffHeight = stepGap * 8;
  const minStaffSpanGap = stepGap * 9.0;
  const maxStaffSpanGap = stepGap * 13.8;
  const keySig = resolveKeySignature(score.key_tonic_pc, score.mode);
  const allScoreVerses = mode === "full" ? buildAllVersesLyrics(score) : [];
  const resolvedActiveVerseObj =
    allScoreVerses.find((v) => v.verse_number === (options.activeVerseNumber ?? 1)) ??
    allScoreVerses[0] ??
    null;
  const resolvedActiveVerse = resolvedActiveVerseObj?.verse_number ?? 1;
  const allVerses =
    options.activeVerseOnly && resolvedActiveVerseObj ? [resolvedActiveVerseObj] : allScoreVerses;
  const beatsPerMeasure = Math.max(1, score.beats_per_measure);

  const rawMeasures = buildMeasures(score, options.maxBeats);
  const visibleMeasures =
    mode === "thumbnail" ? rawMeasures.slice(0, rawMeasures[0]?.isPickup ? 3 : 2) : rawMeasures;

  const systemWidth =
    options.systemWidth ?? (mode === "thumbnail" ? 320 : layout === "grand" ? 680 : 620);
  const targetMeasuresPerSystem =
    mode === "thumbnail"
      ? Math.max(1, visibleMeasures.length)
      : beatsPerMeasure <= 3
        ? systemWidth >= 560
          ? 4
          : 2
        : systemWidth >= 560
          ? 3
          : 2;

  const systemGroups: MeasureWindow[][] = [];
  if (mode === "thumbnail") {
    if (visibleMeasures.length > 0) systemGroups.push(visibleMeasures);
  } else if (score.bar_starts?.length) {
    // Uneven bars: add bars to a line while its closest syllables keep room to be read.
    let room = 0;
    for (const m of visibleMeasures) {
      const width = (m.endBeat - m.startBeat) / closestSyllables(score, m);
      const line = systemGroups[systemGroups.length - 1];
      if (line && (room + width) * SYLLABLE_ROOM_PX <= systemWidth) {
        line.push(m);
        room += width;
      } else {
        systemGroups.push([m]);
        room = width;
      }
    }
  } else if (visibleMeasures.length > 0) {
    const hasPickup = visibleMeasures[0]?.isPickup === true;
    const pickupMeasure = hasPickup ? visibleMeasures[0] : null;
    const fullMeasures = hasPickup ? visibleMeasures.slice(1) : visibleMeasures;

    if (fullMeasures.length === 0) {
      if (pickupMeasure) systemGroups.push([pickupMeasure]);
    } else if (fullMeasures.length <= targetMeasuresPerSystem) {
      systemGroups.push(pickupMeasure ? [pickupMeasure, ...fullMeasures] : [...fullMeasures]);
    } else {
      // Distribute full measures evenly so every system has >=2 full measures without cramming the final bar.
      const totalFull = fullMeasures.length;
      const numSystems =
        targetMeasuresPerSystem === 2
          ? Math.max(1, Math.floor(totalFull / 2))
          : Math.max(1, Math.ceil(totalFull / targetMeasuresPerSystem));
      const base = Math.floor(totalFull / numSystems);
      const extra = totalFull % numSystems;
      let cursor = 0;
      for (let s = 0; s < numSystems; s++) {
        // Place any +1 measure on earlier non-pickup systems (or first system if no pickup) so the ending stays spacious.
        const giveExtra =
          extra > 0 && (hasPickup && numSystems >= 2 ? s >= 1 && s <= extra : s < extra);
        const count = base + (giveExtra ? 1 : 0);
        const slice = fullMeasures.slice(cursor, cursor + count);
        if (s === 0 && pickupMeasure) {
          systemGroups.push([pickupMeasure, ...slice]);
        } else if (slice.length > 0) {
          systemGroups.push(slice);
        }
        cursor += count;
      }
    }
  }

  const systems: EngravedSystem[] = [];
  let yCursor = mode === "thumbnail" ? 18 : 12;
  const systemSpacing = mode === "thumbnail" ? 10 : 12;
  const lyricLineGap = 13.5;
  const lastMeasureNum = visibleMeasures[visibleMeasures.length - 1]?.measureNumber ?? 0;
  const repeatEnd = Boolean(options.repeatEnd);

  // Prepare per-measure accidental state across the whole score cleanly per staff+step
  // Two voices in unison all the way through share one line, drawn as the singer's own if it is one of them.
  const oneLine = new Set<PartName>();
  const activePartsToRender: readonly PartName[] =
    layout === "grand"
      ? STAFF_PAIRS.flatMap(([upper, lower]) => {
          if (!sameNotes(getPartNotes(score, upper), getPartNotes(score, lower))) {
            return [upper, lower];
          }
          const line = lower === myPart ? lower : upper;
          oneLine.add(line);
          return [line];
        })
      : [myPart];
  const stemLenSteps = mode === "thumbnail" ? 5.6 : layout === "grand" ? 5.2 : 6.4;
  const setStem = (note: EngravedNote, up: boolean): void => {
    note.stemUp = up;
    if (note.rhythm === "whole") return;
    const reach = stepGap * (mode === "thumbnail" ? 1.12 : 1.18) - 0.6;
    note.stemX = note.x + (up ? reach : -reach);
    note.stemY2 = note.y + (up ? -1 : 1) * stepGap * stemLenSteps;
  };

  for (let sysIdx = 0; sysIdx < systemGroups.length; sysIdx++) {
    const group = systemGroups[sysIdx];
    if (!group || group.length === 0) continue;

    const showTimeSig = sysIdx === 0 && !score.bar_starts?.length;
    const leftX = layout === "grand" && mode === "full" ? 20 : mode === "thumbnail" ? 8 : 14;
    const rightX = systemWidth - (mode === "thumbnail" ? 8 : 14);
    const clefX = leftX + (mode === "thumbnail" ? 4 : 8);
    const keySigX = clefX + (mode === "thumbnail" ? 20 : 26);
    const accCount = Math.abs(keySig.fifths);
    const accStepPx = mode === "thumbnail" ? 6.5 : 8.5;
    const keySigWidth = accCount * accStepPx;
    const timeSigX = keySigX + keySigWidth + (accCount > 0 ? 6 : 2);
    const firstContentStartX = showTimeSig
      ? timeSigX + (mode === "thumbnail" ? 18 : 22)
      : keySigX + keySigWidth + 10;

    // Measure actual note & stem ink extents for this system so staves and lyrics never collide
    const sysStartBeatRaw = group[0]?.startBeat ?? 0;
    const sysEndBeatRaw = group[group.length - 1]?.endBeat ?? 0;
    let dynamicStaffSpanGap = minStaffSpanGap;
    let bassDropPx = 0;

    if (layout === "grand") {
      const upperInkPoints: { beat: number; minStep: number }[] = [];
      for (const upPart of ["Soprano", "Alto"] as const) {
        const pNotes = getPartNotes(score, upPart);
        for (const n of pNotes) {
          if (n.start_beat < sysStartBeatRaw - 0.001 || n.start_beat >= sysEndBeatRaw - 0.001) {
            continue;
          }
          const spelled = spellMidiForStaff(n.midi, keySig, 0);
          const { rhythm } = classifyRhythm(n.duration_beat, score.beat_unit);
          const downExtent = upPart === "Alto" && rhythm !== "whole" ? stemLenSteps : 1.1;
          upperInkPoints.push({ beat: n.start_beat, minStep: spelled.diatonicStep - downExtent });
        }
      }

      const lowerInkPoints: { beat: number; maxStep: number }[] = [];
      let minBassInkStep = 25;
      for (const loPart of ["Tenor", "Bass"] as const) {
        const pNotes = getPartNotes(score, loPart);
        for (const n of pNotes) {
          if (n.start_beat < sysStartBeatRaw - 0.001 || n.start_beat >= sysEndBeatRaw - 0.001) {
            continue;
          }
          const spelled = spellMidiForStaff(n.midi, keySig, 0);
          const { rhythm } = classifyRhythm(n.duration_beat, score.beat_unit);
          const upExtent = loPart === "Tenor" && rhythm !== "whole" ? stemLenSteps : 1.1;
          lowerInkPoints.push({ beat: n.start_beat, maxStep: spelled.diatonicStep + upExtent });
          if (loPart === "Bass") {
            const downExtent = rhythm !== "whole" ? stemLenSteps : 1.2;
            const lowStep = spelled.diatonicStep - downExtent;
            if (lowStep < minBassInkStep) minBassInkStep = lowStep;
          }
        }
      }

      // Compute tightest collision-free treble-to-bass gap for simultaneous / nearby beats
      let neededGapPx = minStaffSpanGap;
      for (const u of upperInkPoints) {
        const uDrop = Math.max(0, (37 - u.minStep) * stepGap);
        if (uDrop + 6 > neededGapPx) neededGapPx = uDrop + 6;
        for (const l of lowerInkPoints) {
          if (Math.abs(u.beat - l.beat) > 0.75) continue;
          const lRise = Math.max(0, (l.maxStep - 33) * stepGap);
          const pairGap = uDrop + lRise + 6;
          if (pairGap > neededGapPx) neededGapPx = pairGap;
        }
      }
      for (const l of lowerInkPoints) {
        const lRise = Math.max(0, (l.maxStep - 33) * stepGap);
        if (lRise + 6 > neededGapPx) neededGapPx = lRise + 6;
      }
      dynamicStaffSpanGap = Math.max(minStaffSpanGap, Math.min(maxStaffSpanGap, neededGapPx));
      bassDropPx = Math.max(0, (25 - minBassInkStep) * stepGap);
    }

    const topPadding = mode === "thumbnail" ? 14 : 16;
    const lyricOffsetPx =
      allVerses.length > 0 ? Math.max(14, Math.min(28, Math.round(bassDropPx + 7))) : 10;
    const lyricSpace =
      allVerses.length > 0
        ? lyricOffsetPx + (allVerses.length - 1) * lyricLineGap + 7
        : mode === "full"
          ? Math.max(10, Math.round(bassDropPx + 6))
          : 10;
    const upperBottomY = yCursor + topPadding + staffHeight;
    const lowerBottomY = upperBottomY + dynamicStaffSpanGap + staffHeight;

    const staves: EngravedStaff[] = [];
    if (layout === "grand") {
      staves.push({
        id: "upper",
        clef: "treble",
        bottomStep: 37,
        bottomY: upperBottomY,
        topY: upperBottomY - staffHeight,
        lineYs: [
          upperBottomY,
          upperBottomY - 2 * stepGap,
          upperBottomY - 4 * stepGap,
          upperBottomY - 6 * stepGap,
          upperBottomY - 8 * stepGap,
        ],
      });
      staves.push({
        id: "lower",
        clef: "bass",
        bottomStep: 25,
        bottomY: lowerBottomY,
        topY: lowerBottomY - staffHeight,
        lineYs: [
          lowerBottomY,
          lowerBottomY - 2 * stepGap,
          lowerBottomY - 4 * stepGap,
          lowerBottomY - 6 * stepGap,
          lowerBottomY - 8 * stepGap,
        ],
      });
    } else {
      const partSpec = clefForPart(myPart, "part");
      staves.push({
        id: "single",
        clef: partSpec.clef,
        bottomStep: partSpec.bottomStep,
        bottomY: upperBottomY,
        topY: upperBottomY - staffHeight,
        lineYs: [
          upperBottomY,
          upperBottomY - 2 * stepGap,
          upperBottomY - 4 * stepGap,
          upperBottomY - 6 * stepGap,
          upperBottomY - 8 * stepGap,
        ],
      });
    }

    const lowestStaffBottomY = staves[staves.length - 1]?.bottomY ?? upperBottomY;
    const systemHeight = lowestStaffBottomY - yCursor + lyricSpace;

    // Distribute measure widths proportionally to beat durations (giving pickups breathing room)
    const availableMeasureWidth = Math.max(80, rightX - firstContentStartX);
    const measureWeight = (m: MeasureWindow) =>
      m.isPickup ? Math.max(1.35, m.endBeat - m.startBeat) : Math.max(0.5, m.endBeat - m.startBeat);
    const totalGroupWeight = group.reduce((acc, m) => acc + measureWeight(m), 0);

    const engravedMeasures: EngravedMeasure[] = [];
    let measureX = firstContentStartX;
    for (let mi = 0; mi < group.length; mi++) {
      const m = group[mi];
      if (!m) continue;
      const mWidth = (measureWeight(m) / totalGroupWeight) * availableMeasureWidth;
      const x0 = measureX;
      const x1 = mi === group.length - 1 ? rightX : measureX + mWidth;
      const padL = mi === 0 ? (allVerses.length > 1 ? 18 : 12) : 14;
      const isLastOverall = mode === "full" && m.measureNumber === lastMeasureNum;
      const padR = isLastOverall ? (repeatEnd ? 18 : 12) : 10;
      engravedMeasures.push({
        measureNumber: m.measureNumber,
        isPickup: m.isPickup,
        startBeat: m.startBeat,
        endBeat: m.endBeat,
        x0,
        contentX0: x0 + padL,
        contentX1: Math.max(x0 + padL + 8, x1 - padR),
        x1,
        anchors: [],
        showBarlineAfter: true,
        isFinal: isLastOverall && !repeatEnd,
        isRepeatEnd: isLastOverall && repeatEnd,
      });
      measureX = x1;
    }

    // Every verse shapes the spacing, even when one is shown, so the page holds still between verses.
    let spacing = spaceLine(engravedMeasures, allScoreVerses, 1);
    if (!spacing && group.length > 1) {
      const half = Math.ceil(group.length / 2);
      systemGroups.splice(sysIdx, 1, group.slice(0, half), group.slice(half));
      sysIdx--;
      continue;
    }
    for (let squeeze = 0.92; !spacing; squeeze *= 0.92) {
      spacing = spaceLine(engravedMeasures, allScoreVerses, squeeze);
    }
    for (const [i, m] of engravedMeasures.entries()) {
      const moved = spacing[i];
      const before = engravedMeasures[i - 1];
      if (!moved) continue;
      if (before) {
        m.x0 += moved.contentX0 - m.contentX0;
        before.x1 = m.x0;
      }
      Object.assign(m, moved);
    }

    const notes: EngravedNote[] = [];
    const rests: EngravedRest[] = [];
    const beams: EngravedBeam[] = [];
    const ties: EngravedTie[] = [];
    const engravedLyrics: EngravedLyric[] = [];

    const beatToXInSystem = (beat: number): number => {
      for (let mi = 0; mi < engravedMeasures.length; mi++) {
        const m = engravedMeasures[mi];
        if (!m) continue;
        const isLast = mi === engravedMeasures.length - 1;
        if (
          beat >= m.startBeat - 0.001 &&
          (beat < m.endBeat - 0.001 || (isLast && beat <= m.endBeat + 0.001))
        ) {
          return beatToX(m, beat);
        }
      }
      return firstContentStartX;
    };

    const staffById = new Map<string, EngravedStaff>(staves.map((s) => [s.id, s]));
    const noteMapByPart = new Map<PartName, EngravedNote[]>();

    for (const part of activePartsToRender) {
      const partSpec = clefForPart(part, layout);
      const staff = staffById.get(partSpec.staffId);
      if (!staff) continue;

      const rawNotes = getPartNotes(score, part);
      const partEngraved: EngravedNote[] = [];

      for (const m of engravedMeasures) {
        // Measure-scoped accidental tracker keyed by written diatonicStep
        const measureAlterations = new Map<number, number>();
        const measureNotes = rawNotes.filter(
          (n) => n.start_beat >= m.startBeat - 0.001 && n.start_beat < m.endBeat - 0.001,
        );

        // In focused single-part view, emit crisp rests for uncovered gaps inside the measure
        if (layout === "part" && mode === "full") {
          let cursor = m.startBeat;
          for (const n of measureNotes) {
            if (n.start_beat - cursor >= 0.45) {
              const gapRhythm = classifyRhythm(n.start_beat - cursor, score.beat_unit);
              const restRhythm: EngravedRest["rhythm"] =
                gapRhythm.rhythm === "whole" ||
                gapRhythm.rhythm === "half" ||
                gapRhythm.rhythm === "quarter"
                  ? gapRhythm.rhythm
                  : "eighth";
              rests.push({
                staffId: staff.id,
                rhythm: restRhythm,
                x: beatToXInSystem(cursor),
                y: staff.lineYs[2],
              });
            }
            cursor = Math.max(cursor, n.start_beat + n.duration_beat);
          }
          if (measureNotes.length === 0) {
            rests.push({
              staffId: staff.id,
              rhythm: "whole",
              x: (m.contentX0 + m.contentX1) * 0.5,
              y: staff.lineYs[3],
            });
          } else if (m.endBeat - cursor >= 0.45) {
            const gapRhythm = classifyRhythm(m.endBeat - cursor, score.beat_unit);
            const restRhythm: EngravedRest["rhythm"] =
              gapRhythm.rhythm === "whole" ||
              gapRhythm.rhythm === "half" ||
              gapRhythm.rhythm === "quarter"
                ? gapRhythm.rhythm
                : "eighth";
            rests.push({
              staffId: staff.id,
              rhythm: restRhythm,
              x: beatToXInSystem(cursor),
              y: staff.lineYs[2],
            });
          }
        }

        for (let ni = 0; ni < measureNotes.length; ni++) {
          const note: NoteEvent | undefined = measureNotes[ni];
          if (!note) continue;

          const spelled = spellMidiForStaff(note.midi, keySig, partSpec.octaveShiftLetters);
          const writtenLetter = ((spelled.diatonicStep % 7) + 7) % 7;
          const keyDefaultAlter = keySig.letterAlterations[writtenLetter] ?? 0;
          const currentAlter = measureAlterations.get(spelled.diatonicStep) ?? keyDefaultAlter;

          let accidental: AccidentalKind | null = null;
          if (spelled.alter !== currentAlter) {
            if (spelled.alter === 1) accidental = "sharp";
            else if (spelled.alter === -1) accidental = "flat";
            else accidental = "natural";
            measureAlterations.set(spelled.diatonicStep, spelled.alter);
          }

          const { rhythm, dotted, flagCount } = classifyRhythm(note.duration_beat, score.beat_unit);
          const x = beatToXInSystem(note.start_beat);
          const y = stepToY(spelled.diatonicStep, staff.bottomStep, staff.bottomY, stepGap);

          const middleStep = staff.bottomStep + 4;
          const stemUp =
            layout === "grand" && !oneLine.has(part)
              ? part === "Soprano" || part === "Tenor"
              : spelled.diatonicStep < middleStep;

          const eng: EngravedNote = {
            id: `${part}-${note.start_beat}`,
            part,
            staffId: staff.id,
            isMyPart: part === myPart,
            startBeat: note.start_beat,
            durationBeat: note.duration_beat,
            endBeat: note.start_beat + note.duration_beat,
            midi: note.midi,
            diatonicStep: spelled.diatonicStep,
            accidental,
            rhythm,
            dotted,
            stemUp,
            x,
            y,
            stemX: x,
            stemY1: y,
            stemY2: y,
            beamed: false,
            flagCount,
            ledgerYs: computeLedgerYs(
              spelled.diatonicStep,
              staff.bottomStep,
              staff.bottomY,
              stepGap,
            ),
            articulated: note.articulated,
          };

          setStem(eng, stemUp);
          notes.push(eng);
          partEngraved.push(eng);
        }
      }
      noteMapByPart.set(part, partEngraved);
    }

    // Two voices on one pitch share a notehead; otherwise unisons and 2nds sit side by side, the lower
    // voice to the right. Before beams and ties, which follow the notes.
    if (layout === "grand") {
      for (const [upperPart, lowerPart] of STAFF_PAIRS) {
        for (const un of noteMapByPart.get(upperPart) ?? []) {
          for (const ln of noteMapByPart.get(lowerPart) ?? []) {
            if (
              Math.abs(un.startBeat - ln.startBeat) >= 0.01 ||
              Math.abs(un.diatonicStep - ln.diatonicStep) > 1
            ) {
              continue;
            }
            if (
              un.midi === ln.midi &&
              un.dotted === ln.dotted &&
              headKind(un.rhythm) === headKind(ln.rhythm)
            ) {
              (ln.isMyPart ? un : ln).sharesHead = true;
            } else {
              ln.x += stepGap * 1.9;
              ln.stemX += stepGap * 1.9;
            }
          }
        }
      }
    }

    for (const [part, partEngraved] of noteMapByPart) {
      // Compute clean eighth/sixteenth beaming within integer beats inside each measure
      for (const m of engravedMeasures) {
        let i = 0;
        while (i < partEngraved.length) {
          const first = partEngraved[i];
          if (
            !first ||
            first.startBeat < m.startBeat - 0.001 ||
            first.startBeat >= m.endBeat - 0.001 ||
            first.flagCount === 0
          ) {
            i++;
            continue;
          }

          const beatGroup = Math.floor(first.startBeat - m.startBeat + 0.0001);
          const groupNotes: EngravedNote[] = [first];
          let j = i + 1;
          while (j < partEngraved.length) {
            const candidate = partEngraved[j];
            if (
              !candidate ||
              candidate.startBeat >= m.endBeat - 0.001 ||
              candidate.flagCount === 0
            ) {
              break;
            }
            const candBeatGroup = Math.floor(candidate.startBeat - m.startBeat + 0.0001);
            const prev = groupNotes[groupNotes.length - 1];
            if (
              candBeatGroup !== beatGroup ||
              !prev ||
              Math.abs(candidate.startBeat - prev.endBeat) > 0.05
            ) {
              break;
            }
            groupNotes.push(candidate);
            j++;
          }

          if (groupNotes.length >= 2) {
            // One beam, one direction: the note furthest from the middle line decides.
            if (groupNotes.some((n) => n.stemUp !== first.stemUp)) {
              const middle = clefForPart(part, layout).bottomStep + 4;
              const reach = Math.max(...groupNotes.map((n) => Math.abs(n.diatonicStep - middle)));
              const up = groupNotes.some((n) => middle - n.diatonicStep === reach);
              for (const n of groupNotes) setStem(n, up);
            }
            const stemLen = stepGap * stemLenSteps;
            const firstNote = groupNotes[0];
            const lastNote = groupNotes[groupNotes.length - 1];
            if (firstNote && lastNote) {
              // Ensure beam keeps >= minimum stem length from every notehead
              let startBeamY = firstNote.stemUp ? firstNote.y - stemLen : firstNote.y + stemLen;
              let endBeamY = lastNote.stemUp ? lastNote.y - stemLen : lastNote.y + stemLen;
              // Limit gentle slope across the beam
              const maxSlope = 10;
              if (Math.abs(endBeamY - startBeamY) > maxSlope) {
                const avg = (startBeamY + endBeamY) * 0.5;
                const dir = endBeamY > startBeamY ? 1 : -1;
                startBeamY = avg - dir * (maxSlope * 0.5);
                endBeamY = avg + dir * (maxSlope * 0.5);
              }
              const spanX = Math.max(1, lastNote.stemX - firstNote.stemX);
              // Push beam clear of any inner noteheads
              let shiftY = 0;
              for (const gn of groupNotes) {
                const t = (gn.stemX - firstNote.stemX) / spanX;
                const yOnBeam = startBeamY + t * (endBeamY - startBeamY);
                if (gn.stemUp) {
                  const needed = gn.y - stepGap * 4.8;
                  if (yOnBeam > needed) shiftY = Math.min(shiftY, needed - yOnBeam);
                } else {
                  const needed = gn.y + stepGap * 4.8;
                  if (yOnBeam < needed) shiftY = Math.max(shiftY, needed - yOnBeam);
                }
              }
              startBeamY += shiftY;
              endBeamY += shiftY;

              const stemUpdates: { noteId: string; stemY2: number }[] = [];
              for (const gn of groupNotes) {
                const t = (gn.stemX - firstNote.stemX) / spanX;
                const targetY = startBeamY + t * (endBeamY - startBeamY);
                gn.stemY2 = targetY;
                gn.beamed = true;
                stemUpdates.push({ noteId: gn.id, stemY2: targetY });
              }

              beams.push({
                staffId: firstNote.staffId,
                part,
                isMyPart: part === myPart,
                x1: firstNote.stemX,
                y1: startBeamY,
                x2: lastNote.stemX,
                y2: endBeamY,
                beamCount: groupNotes.some((g) => g.flagCount === 2) ? 2 : 1,
                stemUpdates,
              });
            }
          }
          i = j;
        }
      }

      // Curved ties when next note has articulated === false
      for (let ni = 1; ni < partEngraved.length; ni++) {
        const prev = partEngraved[ni - 1];
        const curr = partEngraved[ni];
        if (!prev || !curr || curr.articulated || prev.midi !== curr.midi) continue;
        if (Math.abs(curr.startBeat - prev.endBeat) > 0.05) continue;
        ties.push({
          part,
          isMyPart: prev.isMyPart,
          x1: prev.x + 4,
          y1: prev.y + (prev.stemUp ? 5 : -5),
          x2: curr.x - 4,
          y2: curr.y + (prev.stemUp ? 5 : -5),
          above: !prev.stemUp,
        });
      }
    }

    // Stacked multi-verse syllable lyric placement tightly aligned below lowest staff
    if (allVerses.length > 0) {
      const sysStartBeat = engravedMeasures[0]?.startBeat ?? 0;
      const sysEndBeat = engravedMeasures[engravedMeasures.length - 1]?.endBeat ?? 0;
      const baseLyricY = lowestStaffBottomY + lyricOffsetPx;
      const showVerseNumbers = allVerses.length > 1;
      let numberX = firstContentStartX - 4;

      for (let vi = 0; vi < allVerses.length; vi++) {
        const verse = allVerses[vi];
        if (!verse) continue;
        const isActiveVerse = verse.verse_number === resolvedActiveVerse;
        const lyricY = baseLyricY + vi * lyricLineGap;
        const vSyllables = verse.syllables;
        let hasAnyInSystem = false;

        for (let si = 0; si < vSyllables.length; si++) {
          const syl = vSyllables[si];
          if (!syl) continue;
          if (syl.start_beat < sysStartBeat - 0.001 || syl.start_beat >= sysEndBeat - 0.001) {
            continue;
          }
          hasAnyInSystem = true;
          const nextSylBeat = vSyllables[si + 1]?.start_beat ?? score.total_beats;
          const endBeat = Math.min(sysEndBeat, nextSylBeat);
          const text = syllableLabel(syl);
          const x = beatToXInSystem(syl.start_beat);
          numberX = Math.min(numberX, x - syllableWidth(text) / 2 - 5);
          engravedLyrics.push({
            text,
            verseNumber: verse.verse_number,
            isActiveVerse,
            startBeat: syl.start_beat,
            endBeat,
            x,
            y: lyricY,
          });
        }

        if (showVerseNumbers && hasAnyInSystem) {
          engravedLyrics.push({
            text: `${verse.verse_number}.`,
            verseNumber: verse.verse_number,
            isActiveVerse,
            isVerseNumber: true,
            startBeat: sysStartBeat,
            endBeat: sysEndBeat,
            x: 0,
            y: lyricY,
          });
        }
      }
      for (const l of engravedLyrics) if (l.isVerseNumber) l.x = Math.max(leftX + 12, numberX);
    }

    // Phrase / Section headers in full view (placed clearly above measure bar numbers)
    const phraseLabels: { label: string; x: number; y: number }[] = [];
    if (mode === "full") {
      const sysStart = engravedMeasures[0]?.startBeat ?? 0;
      const sysEnd = engravedMeasures[engravedMeasures.length - 1]?.endBeat ?? 0;
      for (const [i, ph] of score.phrases.entries()) {
        if (ph.start_beat >= sysStart - 0.001 && ph.start_beat < sysEnd - 0.001) {
          const text = ph.section_name?.trim();
          // Name a section where it starts, not on every phrase inside it.
          if (text && text !== score.phrases[i - 1]?.section_name?.trim()) {
            phraseLabels.push({
              label: text,
              x: beatToXInSystem(ph.start_beat),
              y: yCursor + 7,
            });
          }
        }
      }
    }

    systems.push({
      index: sysIdx,
      y: yCursor,
      height: systemHeight,
      startBeat: engravedMeasures[0]?.startBeat ?? 0,
      endBeat: engravedMeasures[engravedMeasures.length - 1]?.endBeat ?? 0,
      leftX,
      rightX,
      clefX,
      keySigX,
      keySigWidth,
      timeSigX,
      showTimeSig,
      measures: engravedMeasures,
      staves,
      notes,
      rests,
      beams,
      ties,
      lyrics: engravedLyrics,
      phraseLabels,
    });

    yCursor += systemHeight + systemSpacing;
  }

  const totalHeight = Math.max(
    mode === "thumbnail" ? 76 : 160,
    yCursor - (systems.length > 0 ? systemSpacing : 0) + 12,
  );

  const beatToPosition = (beat: number): PlayheadPosition | null => {
    for (let si = 0; si < systems.length; si++) {
      const sys = systems[si];
      if (!sys) continue;
      const isLastSys = si === systems.length - 1;
      if (beat >= sys.startBeat - 0.001 && (beat < sys.endBeat - 0.001 || isLastSys)) {
        const clampedBeat = Math.max(sys.startBeat, Math.min(sys.endBeat, beat));
        for (let mi = 0; mi < sys.measures.length; mi++) {
          const m = sys.measures[mi];
          if (!m) continue;
          const isLastM = mi === sys.measures.length - 1;
          if (clampedBeat >= m.startBeat - 0.001 && (clampedBeat < m.endBeat - 0.001 || isLastM)) {
            const topY = (sys.staves[0]?.topY ?? sys.y + 12) - 8;
            const bottomY = (sys.staves[sys.staves.length - 1]?.bottomY ?? sys.y + 60) + 8;
            return {
              systemIndex: si,
              x: beatToX(m, clampedBeat),
              topY,
              bottomY,
            };
          }
        }
      }
    }
    return null;
  };

  const hitTestBeat = (systemIndex: number, localX: number): number | null => {
    const sys = systems[systemIndex];
    if (!sys || sys.measures.length === 0) return null;
    for (const m of sys.measures) {
      if (localX <= m.x1 || m === sys.measures[sys.measures.length - 1]) {
        const rawBeat = interpolate(m.anchors, "x", "beat", localX);
        // Quantize gently to half-beat steps for crisp rehearsal seeking
        return Math.max(0, Math.min(score.total_beats, Math.round(rawBeat * 2) / 2));
      }
    }
    return null;
  };

  return {
    width: systemWidth,
    height: totalHeight,
    mode,
    layout,
    myPart,
    keySig,
    beatsPerMeasure,
    beatUnit: score.beat_unit,
    stepGap,
    systems,
    beatToPosition,
    hitTestBeat,
  };
}
