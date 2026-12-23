import {
  getPartNotes,
  type NoteEvent,
  PART_NAMES,
  type PartName,
  type ScaleMode,
  type SongScore,
  scoreForVerse,
  type VerseLyrics,
} from "../../../src/shared/baml.js";
import {
  barStartBeat,
  CHORAL_POCKET_CENTS,
  DRIFT_CENTS,
  getDiatonicPitchClasses,
  type LoopRange,
  midiToNoteName,
  type PitchFrame,
  type PitchZoomMode,
  syllableLabel,
  type VoiceToggleMap,
} from "../../../src/shared/player-contracts.js";
import { findAmenCodaStartBeat } from "../audio/engine.js";
import { DEFAULT_PART_PALETTE, getPartColors, type PartPaletteScheme } from "../theme/palettes.js";
import { LIGHT_STAGE_CANVAS_THEME, type StageCanvasTheme } from "../theme/styles.js";

export const NOW_LINE_RATIO = 0.28;
/** Pitch readers slip an octave for a moment, so an octave has to last this long to be shown. */
const OCTAVE_SETTLE_SEC = 0.25;
const LYRIC_RAIL_HEIGHT = 44;
const TOP_MARKER_BAND = 24;
const TRACE_CAPACITY = 2048;
const MAX_TRACE_GAP_BEATS = 0.35;
const TRACE_BREAK_ZONE = 3;
const MIN_MY_PART_SPAN_SEMITONES = 12;
const MIN_FULL_SATB_SPAN_SEMITONES = 16;
const DEFAULT_SNAP_THRESHOLD_BEATS = 0.45;
const DRAG_ACTIVATION_PX = 4;
const LEAD_IN_BEATS = 0.35;

// Sunlit-gold accents for completed Golden Phrases & sustained-streak motes (zero per-frame alloc)
const GOLD_FILL_LIGHT = "#D99B26";
const GOLD_FILL_DARK = "#F5C96B";
const GOLD_STROKE_LIGHT = "#B87E14";
const GOLD_STROKE_DARK = "#FFD97D";
export const PALETTE = {
  parchment: "#F7F8FA",
  linen: "#EEF1F5",
  linenBorder: "#DCE2EA",
  ink: "#1B2330",
  inkMuted: "#556070",
  brass: "#8E6E33",
  slate: "#003F88",
  sage: "#1E7A55",
  amber: "#C2801E",
  terracotta: "#B84448",
  neutralDot: "#828B97",
  gridScale: "rgba(27, 35, 48, 0.08)",
  gridFifth: "rgba(142, 110, 51, 0.22)",
  gridTonic: "rgba(0, 63, 136, 0.30)",
  measureLine: "rgba(27, 35, 48, 0.14)",
  beatTick: "rgba(27, 35, 48, 0.055)",
  loopWash: "rgba(142, 110, 51, 0.10)",
  loopBorder: "rgba(142, 110, 51, 0.45)",
  nowLine: "rgba(0, 63, 136, 0.68)",
  myPartFill: "rgba(0, 63, 136, 0.18)",
  myPartActiveFill: "rgba(0, 63, 136, 0.30)",
  myPartStroke: "rgba(0, 63, 136, 0.80)",
  myPartCenter: "rgba(0, 63, 136, 0.94)",
  otherVoiceColor: "#486588",
  lyricHighlightBg: "rgba(0, 63, 136, 0.13)",
  labelHaloFill: "rgba(255, 255, 255, 0.92)",
  labelHaloBorder: "rgba(220, 226, 234, 0.85)",
} as const;

export interface VerticalRange {
  minMidi: number;
  maxMidi: number;
}

export interface DiatonicGridLine {
  midi: number;
  pitchClass: number;
  role: "do" | "sol" | "scale";
  label: string;
}

export interface MeasureBarline {
  beat: number;
  measureNumber: number;
  isPickupStart: boolean;
}

export interface PitchRollRenderState {
  currentBeat: number;
  myPart: PartName;
  zoomMode: PitchZoomMode;
  audibleParts: VoiceToggleMap;
  activeVerseNumber: number;
  activePhraseIndex: number;
  loop: LoopRange | null;
  loopSong?: boolean;
  countInBeatsRemaining: number;
  isPlaying: boolean;
  isScrubbing?: boolean;
  palette?: PartPaletteScheme;
  canvasTheme?: StageCanvasTheme;
  nowTimeSec?: number;
}

export interface PitchRollRendererOptions {
  onSeek?: (beat: number) => void;
  onScrubStateChange?: (isScrubbing: boolean, previewBeat: number | null) => void;
}

export interface Canvas2DContextLike {
  save(): void;
  restore(): void;
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  clearRect(x: number, y: number, w: number, h: number): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  strokeRect(x: number, y: number, w: number, h: number): void;
  beginPath(): void;
  closePath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void;
  arc(x: number, y: number, radius: number, startAngle: number, endAngle: number): void;
  roundRect?(x: number, y: number, w: number, h: number, radii: number): void;
  fill(): void;
  stroke(): void;
  clip(): void;
  rect(x: number, y: number, w: number, h: number): void;
  fillText(text: string, x: number, y: number, maxWidth?: number): void;
  measureText(text: string): { width: number };
  setLineDash(segments: number[]): void;
  fillStyle: string | CanvasGradient | CanvasPattern;
  strokeStyle: string | CanvasGradient | CanvasPattern;
  lineWidth: number;
  lineCap: CanvasLineCap;
  lineJoin: CanvasLineJoin;
  globalAlpha: number;
  font: string;
  textAlign: CanvasTextAlign;
  textBaseline: CanvasTextBaseline;
}

export interface CanvasElementLike {
  width: number;
  height: number;
  getContext(contextId: "2d"): Canvas2DContextLike | null;
}

/** Wide strip canvas scrolled by a transform animation (layered mode). */
export interface StripElementLike extends CanvasElementLike, ScrollTarget {
  parentElement?: ScrollTarget | null;
}

type InkElementLike = CanvasElementLike & { style?: { width: string } };

interface ScrollTarget {
  style: { transform: string; width: string };
  animate?(
    keyframes: { transform: string }[],
    options: { duration: number; easing: string; fill: "both" },
  ): { startTime: unknown; cancel(): void };
}

/** Steady playback scroll of the strip, run by the compositor (Web Animations). */
interface StripScroll {
  anim: { startTime: unknown; cancel(): void } | null;
  /** Shift (CSS px) at t0 and its rate (px/s); valid while the strip has room. */
  shift0: number;
  t0: number;
  pxPerSec: number;
  /** Tempo estimate: beat/time at the start of steady playback. */
  estBeat: number;
  estTime: number;
}

interface PreparedVerse {
  verseNumber: number;
  startBeats: Float64Array;
  endBeats: Float64Array;
  texts: string[];
  hyphenNext: Uint8Array;
  activeWidths: Float32Array;
  inactiveWidths: Float32Array;
}

interface PreparedScore {
  score: SongScore;
  partMinMidi: Record<PartName, number>;
  partMaxMidi: Record<PartName, number>;
  satbMinMidi: number;
  satbMaxMidi: number;
  phraseStarts: Float64Array;
  phraseLabels: string[];
  phraseCaptions: (string | null)[];
  verses: Map<number, PreparedVerse>;
  sortedVerseNumbers: number[];
  firstVerse: PreparedVerse | null;
  firstVerseNumber: number;
  amenCodaStartBeat: number;
  lastVerseNumber: number;
  partNoteHitEndBeats: Record<PartName, Float32Array>;
}

const MIDI_LABELS: readonly string[] = Array.from({ length: 128 }, (_, midi) =>
  midiToNoteName(midi),
);
const VERSE_MARKER_LABELS: readonly string[] = Array.from({ length: 32 }, (_, idx) =>
  idx === 0 ? "" : `Verse ${idx}`,
);
const MEASURE_LABELS: readonly string[] = Array.from({ length: 512 }, (_, idx) =>
  idx === 0 ? "" : String(idx),
);
function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.startsWith("#") ? hex.slice(1) : hex;
  const num = Number.parseInt(clean, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function lerpChannel(a: number, b: number, t: number): number {
  return Math.round(a + (b - a) * t);
}

function interpolateHex(hexA: string, hexB: string, t: number): string {
  const clamped = Math.max(0, Math.min(1, t));
  const [ar, ag, ab] = hexToRgb(hexA);
  const [br, bg, bb] = hexToRgb(hexB);
  const r = lerpChannel(ar, br, clamped).toString(16).padStart(2, "0");
  const g = lerpChannel(ag, bg, clamped).toString(16).padStart(2, "0");
  const b = lerpChannel(ab, bb, clamped).toString(16).padStart(2, "0");
  return `#${r}${g}${b}`.toUpperCase();
}

// Pre-computed LUT across 0..120 cents so render() performs zero string allocations.
const CENTS_COLOR_LUT: readonly string[] = Array.from({ length: 121 }, (_, absCents) => {
  if (absCents <= 22) return PALETTE.sage;
  if (absCents <= CHORAL_POCKET_CENTS) {
    return interpolateHex(PALETTE.sage, "#3E7D4A", (absCents - 22) / (CHORAL_POCKET_CENTS - 22));
  }
  if (absCents <= DRIFT_CENTS) {
    return interpolateHex(
      "#3E7D4A",
      PALETTE.amber,
      (absCents - CHORAL_POCKET_CENTS) / (DRIFT_CENTS - CHORAL_POCKET_CENTS),
    );
  }
  return interpolateHex(PALETTE.amber, PALETTE.terracotta, (absCents - DRIFT_CENTS) / 45);
});

const CENTS_COLOR_LUT_DARK: readonly string[] = Array.from({ length: 121 }, (_, absCents) => {
  if (absCents <= 22) return "#4CD49A";
  if (absCents <= CHORAL_POCKET_CENTS) {
    return interpolateHex("#4CD49A", "#78DE90", (absCents - 22) / (CHORAL_POCKET_CENTS - 22));
  }
  if (absCents <= DRIFT_CENTS) {
    return interpolateHex(
      "#78DE90",
      "#F0AE4A",
      (absCents - CHORAL_POCKET_CENTS) / (DRIFT_CENTS - CHORAL_POCKET_CENTS),
    );
  }
  return interpolateHex("#F0AE4A", "#F06E76", (absCents - DRIFT_CENTS) / 45);
});

export function centsToGradientColor(
  centsDelta: number | null,
  isUncertain: boolean,
  isDark = false,
): string {
  if (isUncertain || centsDelta === null || !Number.isFinite(centsDelta)) {
    return isDark ? "#9097B5" : PALETTE.neutralDot;
  }
  const idx = Math.min(120, Math.max(0, Math.round(Math.abs(centsDelta))));
  const lut = isDark ? CENTS_COLOR_LUT_DARK : CENTS_COLOR_LUT;
  return lut[idx] ?? (isDark ? "#F06E76" : PALETTE.terracotta);
}

export function computePixelsPerBeat(width: number): number {
  const safeWidth = Math.max(240, width);
  return Math.max(48, Math.min(76, 54 + (safeWidth - 360) * 0.018));
}

function scanPartRange(notes: readonly NoteEvent[]): [number, number] | null {
  if (notes.length === 0) return null;
  let min = 127;
  let max = 0;
  for (let i = 0; i < notes.length; i++) {
    const note = notes[i];
    if (!note) continue;
    if (note.midi < min) min = note.midi;
    if (note.midi > max) max = note.midi;
  }
  return min <= max ? [min, max] : null;
}

export function computeVerticalRange(
  score: SongScore,
  myPart: PartName,
  zoomMode: PitchZoomMode,
): VerticalRange {
  let minMidi = 127;
  let maxMidi = 0;

  if (zoomMode === "my-part") {
    const partNotes = getPartNotes(score, myPart);
    const bounds = scanPartRange(partNotes);
    if (bounds) {
      minMidi = bounds[0];
      maxMidi = bounds[1];
    }
  }

  if (minMidi > maxMidi) {
    for (let p = 0; p < PART_NAMES.length; p++) {
      const part = PART_NAMES[p];
      if (!part) continue;
      const bounds = scanPartRange(getPartNotes(score, part));
      if (!bounds) continue;
      if (bounds[0] < minMidi) minMidi = bounds[0];
      if (bounds[1] > maxMidi) maxMidi = bounds[1];
    }
  }

  if (minMidi > maxMidi) {
    minMidi = 56;
    maxMidi = 72;
  }

  let paddedMin = minMidi - 2;
  let paddedMax = maxMidi + 2;
  const minSpan =
    zoomMode === "full-satb" ? MIN_FULL_SATB_SPAN_SEMITONES : MIN_MY_PART_SPAN_SEMITONES;
  const span = paddedMax - paddedMin;
  if (span < minSpan) {
    const extra = (minSpan - span) / 2;
    paddedMin -= extra;
    paddedMax += extra;
  }
  return { minMidi: paddedMin, maxMidi: paddedMax };
}

export function computeDiatonicGrid(
  minMidi: number,
  maxMidi: number,
  keyTonicPc: number,
  mode: ScaleMode,
): DiatonicGridLine[] {
  const pcs = getDiatonicPitchClasses(keyTonicPc, mode);
  const tonicPc = ((keyTonicPc % 12) + 12) % 12;
  const fifthPc = (tonicPc + 7) % 12;
  const lines: DiatonicGridLine[] = [];
  const low = Math.ceil(minMidi);
  const high = Math.floor(maxMidi);

  for (let midi = low; midi <= high; midi++) {
    const pc = ((midi % 12) + 12) % 12;
    if (!pcs.includes(pc)) continue;
    const role: DiatonicGridLine["role"] = pc === tonicPc ? "do" : pc === fifthPc ? "sol" : "scale";
    const noteName = MIDI_LABELS[midi] ?? midiToNoteName(midi);
    lines.push({ midi, pitchClass: pc, role, label: noteName });
  }
  return lines;
}

export function computeMeasureBarlines(
  score: SongScore,
  startBeat: number,
  endBeat: number,
): MeasureBarline[] {
  const pickup = Math.max(0, score.pickup_beats);
  const clampedStart = Math.max(0, startBeat);
  const clampedEnd = Math.min(score.total_beats, endBeat);
  const result: MeasureBarline[] = [];

  if (pickup > 0 && clampedStart <= 0 && clampedEnd >= 0) {
    result.push({ beat: 0, measureNumber: 0, isPickupStart: true });
  }

  for (let idx = 0; ; idx++) {
    const beat = barStartBeat(score, idx);
    if (beat > clampedEnd + 1e-6) break;
    if (beat >= clampedStart - 1e-6) {
      result.push({
        beat,
        measureNumber: idx + 1,
        isPickupStart: false,
      });
    }
  }
  return result;
}

export function findMagneticSnapBeat(
  rawBeat: number,
  score: SongScore,
  thresholdBeats = DEFAULT_SNAP_THRESHOLD_BEATS,
): number {
  const clamped = Math.max(0, Math.min(score.total_beats, rawBeat));
  let bestPhraseBeat = Number.NaN;
  let bestPhraseDist = Number.POSITIVE_INFINITY;

  for (let i = 0; i < score.phrases.length; i++) {
    const phrase = score.phrases[i];
    if (!phrase) continue;
    const dist = Math.abs(clamped - phrase.start_beat);
    if (dist <= thresholdBeats && dist < bestPhraseDist) {
      bestPhraseDist = dist;
      bestPhraseBeat = phrase.start_beat;
    }
  }

  let bestBarBeat = Number.NaN;
  let bestBarDist = Number.POSITIVE_INFINITY;
  const barlines = computeMeasureBarlines(score, 0, score.total_beats);
  for (let i = 0; i < barlines.length; i++) {
    const bar = barlines[i];
    if (!bar) continue;
    const dist = Math.abs(clamped - bar.beat);
    if (dist <= thresholdBeats && dist < bestBarDist) {
      bestBarDist = dist;
      bestBarBeat = bar.beat;
    }
  }

  const endDist = Math.abs(clamped - score.total_beats);
  if (endDist <= thresholdBeats && endDist < bestBarDist) {
    bestBarDist = endDist;
    bestBarBeat = score.total_beats;
  }

  if (
    Number.isFinite(bestPhraseBeat) &&
    (!Number.isFinite(bestBarBeat) || bestPhraseDist <= bestBarDist + 0.12)
  ) {
    return bestPhraseBeat;
  }
  if (Number.isFinite(bestBarBeat)) {
    return bestBarBeat;
  }
  return clamped;
}

function prepareVerse(verse: VerseLyrics, totalBeats: number): PreparedVerse {
  const sorted = [...verse.syllables].sort((a, b) => a.start_beat - b.start_beat);
  const len = sorted.length;
  const startBeats = new Float64Array(len);
  const endBeats = new Float64Array(len);
  const texts = new Array<string>(len);
  const hyphenNext = new Uint8Array(len);

  for (let i = 0; i < len; i++) {
    const syl = sorted[i];
    if (!syl) continue;
    startBeats[i] = syl.start_beat;
    const nextSyl = sorted[i + 1];
    endBeats[i] = nextSyl
      ? Math.min(syl.start_beat + 4, nextSyl.start_beat)
      : Math.min(totalBeats, syl.start_beat + 2);
    texts[i] = syllableLabel(syl);
    hyphenNext[i] = syl.hyphen_next ? 1 : 0;
  }

  return {
    verseNumber: verse.verse_number,
    startBeats,
    endBeats,
    texts,
    hyphenNext,
    activeWidths: new Float32Array(len),
    inactiveWidths: new Float32Array(len),
  };
}

function prepareScore(score: SongScore): PreparedScore {
  const partMinMidi: Record<PartName, number> = { Soprano: 56, Alto: 53, Tenor: 48, Bass: 41 };
  const partMaxMidi: Record<PartName, number> = { Soprano: 74, Alto: 69, Tenor: 65, Bass: 60 };
  let satbMin = 127;
  let satbMax = 0;

  for (let i = 0; i < PART_NAMES.length; i++) {
    const part = PART_NAMES[i];
    if (!part) continue;
    const bounds = scanPartRange(getPartNotes(score, part));
    if (!bounds) continue;
    partMinMidi[part] = bounds[0];
    partMaxMidi[part] = bounds[1];
    if (bounds[0] < satbMin) satbMin = bounds[0];
    if (bounds[1] > satbMax) satbMax = bounds[1];
  }
  if (satbMin > satbMax) {
    satbMin = 48;
    satbMax = 72;
  }

  const phraseStarts = new Float64Array(score.phrases.length);
  const phraseLabels = new Array<string>(score.phrases.length);
  const phraseCaptions = new Array<string | null>(score.phrases.length);
  for (let i = 0; i < score.phrases.length; i++) {
    const phrase = score.phrases[i];
    if (!phrase) continue;
    phraseStarts[i] = phrase.start_beat;
    const section = phrase.section_name?.trim() ?? "";
    // Name a section once, where it starts.
    phraseLabels[i] = section === score.phrases[i - 1]?.section_name?.trim() ? "" : section;
    const cap = phrase.caption?.trim();
    phraseCaptions[i] = cap && cap.length > 0 ? cap : null;
  }

  const verses = new Map<number, PreparedVerse>();
  const sortedVerseNumbers: number[] = [];
  const sortedVerses = [...score.verses].sort((a, b) => a.verse_number - b.verse_number);
  let firstVerse: PreparedVerse | null = null;
  let firstVerseNumber = 1;
  let lastVerseNumber = 1;
  for (let i = 0; i < sortedVerses.length; i++) {
    const v = sortedVerses[i];
    if (!v) continue;
    const preparedVerse = prepareVerse(v, score.total_beats);
    verses.set(v.verse_number, preparedVerse);
    sortedVerseNumbers.push(v.verse_number);
    if (!firstVerse) {
      firstVerse = preparedVerse;
      firstVerseNumber = v.verse_number;
    }
    if (v.verse_number > lastVerseNumber) lastVerseNumber = v.verse_number;
  }

  const amenCodaStartBeat = findAmenCodaStartBeat(score);
  const partNoteHitEndBeats: Record<PartName, Float32Array> = {
    Soprano: new Float32Array(getPartNotes(score, "Soprano").length).fill(-1),
    Alto: new Float32Array(getPartNotes(score, "Alto").length).fill(-1),
    Tenor: new Float32Array(getPartNotes(score, "Tenor").length).fill(-1),
    Bass: new Float32Array(getPartNotes(score, "Bass").length).fill(-1),
  };

  return {
    score,
    partMinMidi,
    partMaxMidi,
    satbMinMidi: satbMin,
    satbMaxMidi: satbMax,
    phraseStarts,
    phraseLabels,
    phraseCaptions,
    verses,
    sortedVerseNumbers,
    firstVerse,
    firstVerseNumber,
    amenCodaStartBeat,
    lastVerseNumber,
    partNoteHitEndBeats,
  };
}

function medianOf3(a: number, b: number, c: number): number {
  if (a > b) {
    if (b > c) return b;
    return Math.min(a, c);
  }
  if (a > c) return a;
  return Math.min(b, c);
}

function drawRoundedBar(
  ctx: Canvas2DContextLike,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
): void {
  const r = Math.min(radius, w * 0.5, h * 0.5);
  if (typeof ctx.roundRect === "function") {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    return;
  }
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

/**
 * Deep Canvas 2D renderer for the horizontal scrolling pitch-roll stage.
 * Uses pre-allocated typed arrays and LUTs so `render()` produces zero heap allocations.
 */
export class PitchRollRenderer {
  private readonly canvas: CanvasElementLike;
  private readonly ctx: Canvas2DContextLike;
  private readonly onSeek?: (beat: number) => void;
  private readonly onScrubStateChange?: (isScrubbing: boolean, previewBeat: number | null) => void;

  private width = 390;
  private height = 460;
  private dpr = 1;
  /** The notes on stage: those of the active verse. */
  private prepared: PreparedScore | null = null;
  private shared: PreparedScore | null = null;
  /** Verses with their own notes. */
  private readonly ownVerses = new Map<number, PreparedScore>();

  // Smooth zoom bounds (no allocations during lerp)
  private currentMinMidi = 54;
  private currentMaxMidi = 74;
  private targetMinMidi = 54;
  private targetMaxMidi = 74;
  private hasZoomTarget = false;

  // Pre-allocated vocal trace ring buffer
  private readonly traceBeat = new Float64Array(TRACE_CAPACITY);
  private readonly traceMidi = new Float32Array(TRACE_CAPACITY);
  private readonly traceCents = new Float32Array(TRACE_CAPACITY);
  private readonly traceZone = new Uint8Array(TRACE_CAPACITY);
  private traceHead = 0;
  private traceCount = 0;
  private lastPushedBeat = Number.NEGATIVE_INFINITY;
  private lastMyPart: PartName = "Soprano";

  // Zero-GC Yousician live tuner cursor state (updates even while paused/idle or during rests)
  private latestDisplayMidi = Number.NaN;
  private latestTargetMidi = Number.NaN;
  private latestCents = Number.NaN;
  private latestZone = TRACE_BREAK_ZONE;
  private latestFrameTimeSec = -1;
  private latestIsBleedUncertain = false;

  // Zero-GC visual pitch marker & trace stabilizer (median-of-3 spike rejection + adaptive 1-Euro EMA)
  private midiWin0 = Number.NaN;
  private midiWin1 = Number.NaN;
  private midiWin2 = Number.NaN;
  private midiWinCount = 0;
  private midiWinTimeSec = -1;
  private traceSmoothMidi = Number.NaN;
  private visualDisplayMidi = Number.NaN;
  private visualCents = Number.NaN;
  private lastVerseEndBeat = Number.POSITIVE_INFINITY;

  private lastRenderTimeSec = 0;

  // Pre-allocated Golden Phrase flags (resized cleanly on setScore, zero per-frame alloc)
  private goldenPhrases = new Uint8Array(0);

  // Pre-allocated grid scratch buffers
  private readonly diatonicPcMask = new Uint8Array(12);
  private readonly gridMidis = new Int16Array(128);
  private readonly gridRoles = new Uint8Array(128); // 0=scale, 1=do, 2=sol
  private gridCount = 0;
  private readonly visibleBarX = new Float64Array(256);
  private readonly visibleBarNums = new Int32Array(256);
  private visibleBarCount = 0;

  // Pointer drag-scrub state
  private pointerId: number | null = null;
  private dragStartX = 0;
  private dragStartBeat = 0;
  private isDragging = false;
  private scrubPreviewBeat = 0;

  // Render-on-demand: skip redraws when nothing visible changed (idle stage costs ~0 CPU).
  private dirty = true;
  private baseAnimating = false;
  private liveDirty = false;
  private liveAnimating = false;
  private readonly lastSig: unknown[] = [];
  // The sung ink. It scrolls with the score, so it repaints for new readings and never for motion.
  private overlayCanvas: InkElementLike | null = null;
  private overlayCtx: Canvas2DContextLike | null = null;
  private geoStageTop = TOP_MARKER_BAND;
  private geoStageBottom = 450;

  // Layered mode (setStrip): the score timeline is drawn into a wide strip canvas only when its
  // content changes (re-anchor, active note/syllable, zoom, theme) and scrolled by a compositor
  // animation in between; sung ink on the overlay, which scrolls with it; Now line and labels on the main canvas.
  private strip: StripElementLike | null = null;
  private fixedCountIn = 0;
  private fixedCaption: string | null = null;
  private stripCtx: Canvas2DContextLike | null = null;
  private stripW = 0;
  private stripAnchor = 0;
  private stripShiftPx = Number.NaN;
  private readonly scroll: StripScroll = {
    anim: null,
    shift0: 0,
    t0: 0,
    pxPerSec: 0,
    estBeat: Number.NaN,
    estTime: 0,
  };
  private screenDpr = 1;
  private activeBeat = 0;
  private inkDirty = false;
  private inkShown = false;
  private scroller: ScrollTarget | null = null;
  private lastHitBeat = Number.NEGATIVE_INFINITY;
  /** Beat of the newest voiced trace point (silent frames add no visible ink). */
  private lastVoicedBeat = Number.NEGATIVE_INFINITY;
  private marker: HTMLElement | null = null;
  private markerColor = "";
  /** Whole octaves between the voice and its note: as last read, since when, and as shown. */
  private octave = 0;
  private octaveSince = 0;
  private octaveShown = 0;

  /** Optional independent layer. The single-canvas path remains available to embedders. */
  setMarker(element: HTMLElement | null) {
    if (this.marker) this.marker.hidden = true;
    this.marker = element;
    this.markerColor = "";
    if (element) element.hidden = true;
    this.liveDirty = true;
  }
  private readonly fixedSig: unknown[] = [];

  constructor(canvas: CanvasElementLike, options: PitchRollRendererOptions = {}) {
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("PitchRollRenderer requires a 2D canvas context.");
    }
    this.canvas = canvas;
    this.ctx = ctx;
    this.onSeek = options.onSeek;
    this.onScrubStateChange = options.onScrubStateChange;
  }

  /** True while a compositor animation is scrolling the score, so frames are not needed for motion. */
  get scrollsItself(): boolean {
    return this.scroll.anim !== null;
  }

  /** True while a redraw is pending or an animation is in flight (callers keep the frame loop hot). */
  wantsFrame(): boolean {
    return (
      this.dirty || this.liveDirty || this.inkDirty || this.baseAnimating || this.liveAnimating
    );
  }

  /** Attach the ink canvas, a sibling of the strip (or null to draw ink on the stage). */
  setOverlay(canvas: InkElementLike | null): void {
    this.overlayCanvas = canvas;
    this.overlayCtx = canvas?.getContext("2d") ?? null;
    this.sizeStrip();
    this.dirty = true;
  }

  /** Layered mode (needs the overlay): `strip` = wide scrolling score canvas. */
  setStrip(strip: StripElementLike | null): void {
    this.strip = strip;
    this.stripCtx = strip?.getContext("2d") ?? null;
    this.scroller = strip?.parentElement ?? strip;
    this.sizeStrip();
    this.dirty = true;
  }

  private sizeStrip(): void {
    if (!this.strip) return;
    // ponytail: ~1/3 screen (120-320 px) of scroll room. Note/syllable changes redraw the strip a few
    // times a second anyway, and every committed frame costs more the wider the strip layer is.
    this.stripW = this.width + Math.max(120, Math.min(320, Math.round(this.width / 3)));
    this.strip.width = Math.round(this.stripW * this.dpr);
    this.strip.height = Math.round(this.height * this.dpr);
    this.strip.style.width = `${this.stripW}px`;
    if (this.overlayCanvas) {
      // Ink ends at the Now line, plus however far the strip has scrolled.
      const inkW = Math.ceil(this.stripW - this.width * (1 - NOW_LINE_RATIO)) + 8;
      this.overlayCanvas.width = Math.round(inkW * this.dpr);
      this.overlayCanvas.height = Math.round(this.height * this.dpr);
      if (this.overlayCanvas.style) this.overlayCanvas.style.width = `${inkW}px`;
    }
    this.stopScroll();
  }

  /** Records the drawn render-state signature; true when any field differs from the last frame. */
  private syncSignature(state: PitchRollRenderState, layered = false): boolean {
    const loop = state.loop;
    // Bitwise | (not ||) so every slot is updated, allocation-free.
    return (
      (this.sigSet(0, layered ? 0 : this.isDragging ? this.scrubPreviewBeat : state.currentBeat) |
        this.sigSet(1, state.myPart) |
        this.sigSet(2, state.zoomMode) |
        this.sigSet(3, state.audibleParts) |
        this.sigSet(4, state.activeVerseNumber) |
        this.sigSet(5, state.activePhraseIndex) |
        this.sigSet(6, loop?.startBeat) |
        this.sigSet(7, loop?.endBeat) |
        this.sigSet(8, state.loopSong) |
        this.sigSet(9, state.countInBeatsRemaining) |
        this.sigSet(10, state.isPlaying) |
        this.sigSet(11, state.palette) |
        this.sigSet(12, state.canvasTheme)) !==
      0
    );
  }

  private sigSet(i: number, v: unknown, sig: unknown[] = this.lastSig): number {
    if (i < sig.length && Object.is(sig[i], v)) return 0;
    sig[i] = v;
    return 1;
  }

  /** Key of the my-part notes drawn as current / lead-in at `beat` (strip redraws when it changes). */
  private noteStateKey(myPart: PartName, beat: number): number {
    const prepared = this.prepared;
    if (!prepared) return 0;
    const notes = getPartNotes(prepared.score, myPart);
    const cycleMax = this.lastVerseEndBeat;
    let current = 0;
    let lead = 0;
    for (let i = 0; i < notes.length; i++) {
      const note = notes[i];
      if (!note || note.start_beat >= cycleMax - 1e-4) continue;
      if (note.start_beat > beat + LEAD_IN_BEATS) break;
      const end = Math.min(cycleMax, note.start_beat + note.duration_beat);
      if (end - note.start_beat <= 1e-4) continue;
      // Sum: both notes count as current on a shared boundary beat.
      if (beat >= note.start_beat && beat <= end) current += i + 1;
      else if (note.start_beat > beat) lead = i + 1;
    }
    return current + lead * 1e5;
  }

  /** Key of the active syllable and how many have started (they turn muted) at `beat`. */
  private syllableStateKey(activeVerseNumber: number, beat: number): number {
    const prepared = this.prepared;
    const verse = prepared ? (prepared.verses.get(activeVerseNumber) ?? prepared.firstVerse) : null;
    if (!verse) return 0;
    const cycleMax = this.lastVerseEndBeat;
    let started = 0;
    let active = 0;
    for (let i = 0; i < verse.texts.length; i++) {
      const sb = verse.startBeats[i] ?? 0;
      if (sb >= cycleMax - 1e-4) continue;
      if (sb > beat) break;
      if (sb < beat) started += 1;
      if (beat < Math.min(cycleMax, verse.endBeats[i] ?? sb + 1)) active = i + 1;
    }
    return started * 1e4 + active;
  }

  /**
   * Layered frame: redraw the strip only when its content changes, otherwise just move it (compositor
   * animation); redraw the labels only when they change, and the narrow live layer while a voice shows.
   */
  private renderLayered(
    state: PitchRollRenderState,
    sctx: Canvas2DContextLike,
    octx: Canvas2DContextLike,
    nowTimeSec: number,
    dt: number,
  ): void {
    const beat = this.isDragging ? this.scrubPreviewBeat : state.currentBeat;
    this.activeBeat = beat;
    this.lastMyPart = state.myPart;
    const pxPerBeat = computePixelsPerBeat(this.width);

    const prevMin = this.currentMinMidi;
    const prevMax = this.currentMaxMidi;
    if (this.prepared) {
      this.updateVerticalZoom(this.prepared, state.myPart, state.zoomMode, state.isPlaying);
    }
    const zoomMoved = prevMin !== this.currentMinMidi || prevMax !== this.currentMaxMidi;
    const sigChanged =
      (Number(this.syncSignature(state, true)) |
        this.sigSet(16, this.noteStateKey(state.myPart, beat)) |
        this.sigSet(17, this.syllableStateKey(state.activeVerseNumber, beat))) !==
      0;
    const margin = this.stripW - this.width;
    let shift = (beat - this.stripAnchor) * pxPerBeat;
    const drawStrip = this.dirty || sigChanged || zoomMoved || !(shift >= 0 && shift <= margin);
    // Steady playback with scroll room left (note/syllable changes, ~3/s): repaint in place and
    // let the running scroll continue. Re-anchoring swaps pixels and transform together, which
    // Safari can commit a frame apart (a visible one-frame jump).
    const inPlace =
      drawStrip && state.isPlaying && !this.isDragging && shift >= 0 && shift <= margin;
    if (drawStrip) {
      this.dirty = false;
      if (!inPlace) {
        // Scrubbing can go either way: leave room on both sides.
        this.stripAnchor = this.isDragging ? beat - (margin * 0.5) / pxPerBeat : beat;
        shift = (beat - this.stripAnchor) * pxPerBeat;
      }
      this.renderBase(sctx, this.stripW, this.stripAnchor, state);
    }
    if (drawStrip && !inPlace) this.stopScroll();
    const shiftPx = this.scrollStrip(
      shift,
      beat,
      nowTimeSec,
      state.isPlaying && !this.isDragging,
      pxPerBeat,
      margin,
    );
    const displayBeat = this.stripAnchor + shiftPx / pxPerBeat;
    const fixed = this.syncFixed(state);
    if (fixed > 0) this.renderLabels(state);

    const leftBeat = displayBeat - (this.width * NOW_LINE_RATIO) / pxPerBeat;
    const inkVisible = this.lastVoicedBeat >= leftBeat - 0.5 || this.lastHitBeat >= leftBeat;
    if (
      this.inkDirty ||
      fixed === 2 ||
      ((inkVisible || this.inkShown) && ((drawStrip && !inPlace) || zoomMoved))
    ) {
      this.inkDirty = false;
      this.inkShown = inkVisible;
      octx.save();
      octx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      octx.clearRect(0, 0, this.stripW, this.height);
      if (this.prepared) this.renderInk(octx, this.prepared, state, displayBeat, this.stripAnchor);
      octx.restore();
    }
    if (this.prepared && (this.liveDirty || this.liveAnimating || zoomMoved)) {
      this.liveDirty = false;
      this.moveMarker(state.canvasTheme ?? LIGHT_STAGE_CANVAS_THEME, nowTimeSec, dt);
    }
    this.baseAnimating = state.isPlaying;
    this.liveAnimating = Number.isFinite(this.visualDisplayMidi);
  }

  /** Clears and redraws the fixed text layer: left-edge note names, count-in and phrase caption. */
  private renderLabels(state: PitchRollRenderState): void {
    const ctx = this.ctx;
    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);
    this.drawFixed(ctx, state.canvasTheme ?? LIGHT_STAGE_CANVAS_THEME);
    ctx.restore();
  }

  private stopScroll(): void {
    this.scroll.anim?.cancel();
    this.scroll.anim = null;
    this.stripShiftPx = Number.NaN;
  }

  /**
   * Positions the strip for `shift` px and returns the shift actually shown. Steady playback hands
   * the scroll to a linear Web Animation (no per-frame style writes or canvas uploads; Chrome still
   * ticks its style each frame); re-synced on > 2 px drift from the audio clock, tempo change, seek
   * or pause.
   */
  private scrollStrip(
    shift: number,
    beat: number,
    nowSec: number,
    steady: boolean,
    pxPerBeat: number,
    margin: number,
  ): number {
    const strip = this.scroller;
    if (!strip) return shift;
    const sc = this.scroll;
    if (sc.anim) {
      const predicted = sc.shift0 + (nowSec - sc.t0) * sc.pxPerSec;
      const drift = Math.abs(predicted - shift);
      if (steady && drift <= 2 && predicted <= margin) return predicted;
      // Seek/jump, or drifting again soon after a sync (tempo change): restart the tempo estimate.
      if (drift > 8 || (drift > 2 && nowSec - sc.t0 < 1)) sc.estBeat = Number.NaN;
      this.stopScroll();
    }
    // Tempo estimate from the audio-clock beat over >= 0.25 s of steady playback.
    if (!steady || !Number.isFinite(sc.estBeat) || beat < sc.estBeat) {
      sc.estBeat = steady ? beat : Number.NaN;
      sc.estTime = nowSec;
    }
    const span = nowSec - sc.estTime;
    if (steady && span >= 0.25 && strip.animate) {
      const pxPerSec = ((beat - sc.estBeat) / span) * pxPerBeat;
      const duration = (margin - shift) / pxPerSec;
      if (pxPerSec > 1 && duration > 0.05) {
        // Base style = start keyframe and fill "both": the frame's timeline time can precede
        // `startTime` (performance.now() runs ahead of the rAF frame time), and a before-phase frame
        // must not flash the stale inline transform (measured: one-frame jumps of up to 34 px).
        const from = `translate3d(${-shift}px,0,0)`;
        strip.style.transform = from;
        sc.anim = strip.animate(
          [{ transform: from }, { transform: `translate3d(${-margin}px,0,0)` }],
          {
            duration: duration * 1000,
            easing: "linear",
            fill: "both",
          },
        );
        sc.anim.startTime = nowSec * 1000;
        sc.shift0 = shift;
        sc.t0 = nowSec;
        sc.pxPerSec = pxPerSec;
        return shift;
      }
    }
    // Device-pixel snapped so the strip stays crisp and the overlay ink lines up with it.
    const sd = this.screenDpr;
    const shiftPx = Math.round(shift * sd) / sd;
    if (shiftPx !== this.stripShiftPx) {
      this.stripShiftPx = shiftPx;
      strip.style.transform = `translate3d(${-shiftPx}px,0,0)`;
    }
    return shiftPx;
  }

  /**
   * Updates the fixed labels (left-edge note names, count-in, phrase caption): 2 = layer
   * geometry/theme/part changed, 1 = only the count-in or caption changed, 0 = nothing.
   */
  private syncFixed(state: PitchRollRenderState): number {
    const prepared = this.prepared;
    this.fixedLabels(state);
    const f = this.fixedSig;
    const key = `${this.width} ${this.height} ${this.dpr} ${this.currentMinMidi} ${this.currentMaxMidi} ${this.geoStageBottom} ${state.myPart}`;
    const geo =
      this.sigSet(0, prepared, f) |
      this.sigSet(1, state.canvasTheme, f) |
      this.sigSet(2, key, f) |
      this.sigSet(3, state.palette, f);
    const labels = this.sigSet(4, `${this.fixedCountIn} ${this.fixedCaption}`, f);
    return geo ? 2 : labels;
  }

  private fixedLabels(state: PitchRollRenderState): void {
    const prepared = this.prepared;
    const verse = prepared
      ? (prepared.verses.get(state.activeVerseNumber) ?? prepared.firstVerse)
      : null;
    const hasRail = prepared
      ? this.hasVisibleLyricRail(prepared.score, state.activeVerseNumber)
      : false;
    this.fixedCaption =
      prepared && hasRail && !(verse && verse.texts.length > 0)
        ? (prepared.phraseCaptions[state.activePhraseIndex] ?? null)
        : null;
    this.fixedCountIn =
      state.countInBeatsRemaining > 0 ? Math.ceil(state.countInBeatsRemaining) : 0;
  }

  private drawFixed(ctx: Canvas2DContextLike, theme: StageCanvasTheme): void {
    const countIn = this.fixedCountIn;
    const caption = this.fixedCaption;
    if (this.prepared) {
      const stageTop = this.geoStageTop;
      const stageBottom = this.geoStageBottom;
      const nowX = this.width * NOW_LINE_RATIO;
      ctx.strokeStyle = theme.nowLine;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(nowX, stageTop);
      ctx.lineTo(nowX, stageBottom);
      ctx.stroke();
      this.renderNoteNames(
        ctx,
        theme,
        stageTop,
        stageBottom,
        this.currentMinMidi,
        this.currentMaxMidi,
      );
      if (countIn > 0) {
        ctx.fillStyle = theme.brass;
        ctx.font = "700 28px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(String(countIn), nowX, stageTop + 22);
      }
      if (caption) {
        ctx.fillStyle = theme.ink;
        ctx.font = "500 16px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(
          caption,
          this.width * 0.5,
          stageBottom + LYRIC_RAIL_HEIGHT * 0.5,
          this.width - 24,
        );
      }
    }
  }

  /** Hit fills and the sung trace, laid out around `origin` (the beat under the Now line at zero shift). */
  private renderInk(
    ctx: Canvas2DContextLike,
    prepared: PreparedScore,
    state: PitchRollRenderState,
    beat: number,
    origin = beat,
  ): void {
    const theme = state.canvasTheme ?? LIGHT_STAGE_CANVAS_THEME;
    const stageTop = this.geoStageTop;
    const stageBottom = this.geoStageBottom;
    const nowX = this.width * NOW_LINE_RATIO;
    const pxPerBeat = computePixelsPerBeat(this.width);
    const leftBeat = beat - nowX / pxPerBeat;
    const originX = nowX + (beat - origin) * pxPerBeat;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, stageTop, this.stripW || this.width, stageBottom - stageTop);
    ctx.clip();
    if (this.lastHitBeat >= leftBeat) {
      this.renderHits(ctx, prepared, state.myPart, theme, beat, originX, pxPerBeat, leftBeat);
    }
    this.renderVocalTrace(ctx, theme, beat, originX, pxPerBeat, leftBeat);
    ctx.restore();
  }

  setScore(score: SongScore | null): void {
    this.dirty = true;
    this.shared = score ? prepareScore(score) : null;
    this.prepared = this.shared;
    this.ownVerses.clear();
    for (const own of score?.verse_music ?? []) {
      if (!score) break;
      const prepared = prepareScore(scoreForVerse(score, own.verses[0]));
      for (const verse of own.verses) this.ownVerses.set(verse, prepared);
    }
    this.lastVerseEndBeat = score ? score.total_beats : Number.POSITIVE_INFINITY;
    this.hasZoomTarget = false;
    let phraseCapacity = score ? score.phrases.length : 0;
    if (score) {
      for (let i = 0; i < score.phrases.length; i++) {
        const idx = score.phrases[i]?.index ?? i;
        if (idx + 1 > phraseCapacity) phraseCapacity = idx + 1;
      }
    }
    if (this.goldenPhrases.length !== phraseCapacity) {
      this.goldenPhrases = new Uint8Array(phraseCapacity);
    } else {
      this.goldenPhrases.fill(0);
    }
    this.clearTrace();
    for (let p = 0; p < 12; p++) {
      this.diatonicPcMask[p] = 0;
    }
    if (score) {
      const pcs = getDiatonicPitchClasses(score.key_tonic_pc, score.mode);
      for (let i = 0; i < pcs.length; i++) {
        const pc = pcs[i];
        if (pc !== undefined && pc >= 0 && pc < 12) {
          this.diatonicPcMask[pc] = 1;
        }
      }
    }
  }

  resetGoldenPhrases(): void {
    this.dirty = true;
    this.goldenPhrases.fill(0);
  }

  isPhraseGolden(phraseIndex: number): boolean {
    return (
      phraseIndex >= 0 &&
      phraseIndex < this.goldenPhrases.length &&
      this.goldenPhrases[phraseIndex] === 1
    );
  }

  markPhraseGolden(phraseIndex: number): void {
    if (phraseIndex < 0 || phraseIndex >= this.goldenPhrases.length) return;
    if (this.goldenPhrases[phraseIndex] === 1) return;
    this.goldenPhrases[phraseIndex] = 1;
    this.dirty = true;
  }

  getPhraseHitRatio(phraseIndex: number, part?: PartName): number {
    const prepared = this.prepared;
    if (!prepared) return 0;
    const activePart = part ?? this.lastMyPart;
    const partNotes = getPartNotes(prepared.score, activePart);
    const hitEnds = prepared.partNoteHitEndBeats[activePart];
    let totalBeats = 0;
    let hitBeats = 0;
    for (let i = 0; i < partNotes.length; i++) {
      const note = partNotes[i];
      if (!note || note.phrase_index !== phraseIndex) continue;
      const dur = note.duration_beat;
      if (dur <= 0) continue;
      totalBeats += dur;
      const hitEnd = hitEnds[i] ?? -1;
      if (hitEnd > note.start_beat) {
        const covered = Math.min(dur, hitEnd - note.start_beat);
        if (covered > 0) {
          hitBeats += covered;
        }
      }
    }
    if (totalBeats <= 0) return 0;
    return Math.max(0, Math.min(1, hitBeats / totalBeats));
  }

  resize(cssWidth: number, cssHeight: number, devicePixelRatio = 1): void {
    const nextW = Math.max(1, Math.round(cssWidth));
    const nextH = Math.max(1, Math.round(cssHeight));
    // ponytail: DPR capped at 2 — 3x phone canvases cost 2.25x the raster/upload for no visible gain.
    const nextDpr = Math.max(1, Math.min(2, devicePixelRatio || 1));
    this.screenDpr = devicePixelRatio || 1;
    if (nextW === this.width && nextH === this.height && nextDpr === this.dpr) {
      return;
    }
    this.dirty = true;
    this.width = nextW;
    this.height = nextH;
    this.dpr = nextDpr;
    this.canvas.width = Math.round(nextW * nextDpr);
    this.canvas.height = Math.round(nextH * nextDpr);
    this.sizeStrip();
  }

  clearHits(): void {
    this.dirty = true;
    this.inkDirty = true;
    this.lastHitBeat = Number.NEGATIVE_INFINITY;
    for (const prepared of [this.shared, ...this.ownVerses.values()]) {
      for (const part of PART_NAMES) prepared?.partNoteHitEndBeats[part].fill(-1);
    }
  }

  resetMarker(): void {
    if (this.marker) this.marker.hidden = true;
    this.dirty = true;
    this.octave = 0;
    this.showOctave(0);
    this.latestDisplayMidi = Number.NaN;
    this.latestTargetMidi = Number.NaN;
    this.latestCents = Number.NaN;
    this.latestZone = TRACE_BREAK_ZONE;
    this.latestFrameTimeSec = -1;
    this.latestIsBleedUncertain = false;
    this.midiWin0 = Number.NaN;
    this.midiWin1 = Number.NaN;
    this.midiWin2 = Number.NaN;
    this.midiWinCount = 0;
    this.midiWinTimeSec = -1;
    this.traceSmoothMidi = Number.NaN;
    this.visualDisplayMidi = Number.NaN;
    this.visualCents = Number.NaN;
  }

  /** Clears ink trail and per-note hit progress without blinking the live pitch marker. */
  clearInkAndHits(): void {
    this.traceHead = 0;
    this.traceCount = 0;
    this.lastPushedBeat = Number.NEGATIVE_INFINITY;
    this.lastVoicedBeat = Number.NEGATIVE_INFINITY;
    this.clearHits();
  }

  /**
   * Preserves trailing vocal ink and smooth marker state across a natural strophic verse wrap
   * by shifting existing trace beats by -prevVerseEndBeat while resetting hit progress for the new verse.
   */
  handleVerseWrap(prevVerseEndBeat: number): void {
    if (!Number.isFinite(prevVerseEndBeat) || prevVerseEndBeat <= 0) {
      this.clearInkAndHits();
      return;
    }
    const count = this.traceCount;
    const startIdx = (this.traceHead - count + TRACE_CAPACITY) % TRACE_CAPACITY;
    for (let k = 0; k < count; k++) {
      const idx = (startIdx + k) % TRACE_CAPACITY;
      this.traceBeat[idx] = (this.traceBeat[idx] ?? 0) - prevVerseEndBeat;
    }
    if (Number.isFinite(this.lastPushedBeat)) {
      this.lastPushedBeat -= prevVerseEndBeat;
    }
    if (Number.isFinite(this.lastVoicedBeat)) {
      this.lastVoicedBeat -= prevVerseEndBeat;
    }
    this.clearHits();
  }

  clearTrace(): void {
    this.clearInkAndHits();
    this.resetMarker();
  }

  pushPitchFrame(frame: PitchFrame, isPlaying = true, nowTimeSec?: number): void {
    const wallSec =
      nowTimeSec ?? (this.lastRenderTimeSec > 0 ? this.lastRenderTimeSec : frame.timestampSec);
    // Pitchless frames change nothing on screen. The marker fades by age.
    if (frame.midiFloat !== null) {
      this.liveDirty = true;
      if (isPlaying) this.inkDirty = true;
    }
    this.latestIsBleedUncertain = frame.isBleedUncertain;

    // Octave-fold display pitch into the target note's register so octave-matched singers stay visible.
    let displayMidi = Number.NaN;
    if (!frame.isBleedUncertain && frame.midiFloat !== null && Number.isFinite(frame.midiFloat)) {
      if (
        frame.targetMidi !== null &&
        frame.centsDelta !== null &&
        Number.isFinite(frame.centsDelta)
      ) {
        displayMidi = frame.targetMidi + frame.centsDelta / 100;
        const octave = Math.round((frame.midiFloat - displayMidi) / 12);
        // A note that is simply wrong says nothing about the octave.
        if (octave !== 0 && Math.abs(frame.centsDelta) > 150) {
          this.octaveSince = wallSec;
        } else if (octave !== this.octave) {
          this.octave = octave;
          this.octaveSince = wallSec;
        } else if (wallSec - this.octaveSince >= OCTAVE_SETTLE_SEC) this.showOctave(octave);
      } else {
        displayMidi = frame.midiFloat;
      }
    }

    const zoneCode =
      frame.zone === "in-pocket"
        ? 0
        : frame.zone === "drift"
          ? 1
          : frame.zone === "off-pitch"
            ? 2
            : TRACE_BREAK_ZONE;

    if (isPlaying && frame.beat < this.lastPushedBeat - 0.5) {
      // Phrase-loop wrap or backward scrub: start fresh ink wake while keeping live marker steady.
      this.clearInkAndHits();
    }

    // Single-frame spike rejection (median-of-3): rejects 1-frame harmonic glitches while
    // snapping to genuine steps in 2 hops (~11ms) with zero extra stacked EMA lag.
    let stabilizedMidi = displayMidi;
    if (Number.isFinite(displayMidi)) {
      if (this.midiWinTimeSec >= 0 && Math.abs(wallSec - this.midiWinTimeSec) > 0.18) {
        this.midiWinCount = 0;
        this.traceSmoothMidi = Number.NaN;
      }
      this.midiWinTimeSec = wallSec;
      this.midiWin0 = this.midiWin1;
      this.midiWin1 = this.midiWin2;
      this.midiWin2 = displayMidi;
      if (this.midiWinCount < 3) {
        this.midiWinCount += 1;
      }

      if (this.midiWinCount >= 3) {
        stabilizedMidi = medianOf3(this.midiWin0, this.midiWin1, this.midiWin2);
      } else if (this.midiWinCount === 2 && Math.abs(this.midiWin1 - this.midiWin2) < 0.85) {
        stabilizedMidi = (this.midiWin1 + this.midiWin2) * 0.5;
      }

      this.traceSmoothMidi = stabilizedMidi;
      this.latestDisplayMidi = stabilizedMidi;
      this.latestTargetMidi = frame.targetMidi ?? Number.NaN;
      this.latestCents = frame.centsDelta ?? Number.NaN;
      this.latestZone = frame.isBleedUncertain ? TRACE_BREAK_ZONE : zoneCode;
      this.latestFrameTimeSec = wallSec;
    } else {
      this.traceSmoothMidi = Number.NaN;
    }

    if (!isPlaying) {
      // While paused/stopped, drive the live tuner orb without stacking duplicate-beat trace points.
      return;
    }

    const idx = this.traceHead;
    this.traceBeat[idx] = frame.beat;
    this.traceMidi[idx] = Number.isFinite(this.traceSmoothMidi)
      ? this.traceSmoothMidi
      : displayMidi;
    this.traceCents[idx] = frame.centsDelta ?? Number.NaN;
    this.traceZone[idx] = zoneCode;

    this.traceHead = (idx + 1) % TRACE_CAPACITY;
    if (this.traceCount < TRACE_CAPACITY) {
      this.traceCount += 1;
    }
    this.lastPushedBeat = frame.beat;
    if (Number.isFinite(this.traceMidi[idx] ?? Number.NaN)) this.lastVoicedBeat = frame.beat;

    // Update Yousician-style per-note hit progress fill (zero allocation).
    if (
      frame.zone === "in-pocket" &&
      !frame.isOnsetGrace &&
      Number.isFinite(displayMidi) &&
      this.prepared
    ) {
      const partNotes = getPartNotes(this.prepared.score, this.lastMyPart);
      const hitEnds = this.prepared.partNoteHitEndBeats[this.lastMyPart];
      for (let i = 0; i < partNotes.length; i++) {
        const note = partNotes[i];
        if (!note) continue;
        const noteEnd = note.start_beat + note.duration_beat;
        if (frame.beat >= note.start_beat - 0.08 && frame.beat <= noteEnd + 0.08) {
          const prevHit = hitEnds[i] ?? -1;
          const nextHit = Math.min(noteEnd, Math.max(note.start_beat, frame.beat));
          if (nextHit > prevHit) {
            hitEnds[i] = nextHit;
            if (nextHit > this.lastHitBeat) this.lastHitBeat = nextHit;
          }
          break;
        }
        if (note.start_beat > frame.beat + 0.1) break;
      }
    }
  }

  private showOctave(octave: number): void {
    if (octave === this.octaveShown) return;
    this.octaveShown = octave;
    const { marker } = this;
    if (!marker) return;
    marker.dataset.octave = octave === 0 ? "" : octave < 0 ? "low" : "high";
    const tag = marker.firstElementChild;
    const many = Math.abs(octave);
    if (tag && many > 0) {
      tag.textContent = `${many > 1 ? `${many} octaves` : "Octave"} too ${octave < 0 ? "low" : "high"}`;
    }
  }

  getTraceCount(): number {
    return this.traceCount;
  }

  getVisualDisplayMidi(): number {
    return this.visualDisplayMidi;
  }

  handlePointerDown(clientX: number, pointerId: number, currentBeat: number): void {
    if (!this.prepared) return;
    this.dirty = true;
    this.pointerId = pointerId;
    this.dragStartX = clientX;
    this.dragStartBeat = currentBeat;
    this.isDragging = false;
    this.scrubPreviewBeat = currentBeat;
  }

  handlePointerMove(clientX: number, pointerId: number): number | null {
    if (this.pointerId !== pointerId || !this.prepared) return null;
    this.dirty = true;
    const dx = clientX - this.dragStartX;
    if (!this.isDragging && Math.abs(dx) >= DRAG_ACTIVATION_PX) {
      this.isDragging = true;
    }
    if (!this.isDragging) return null;

    const pxPerBeat = computePixelsPerBeat(this.width);
    const rawBeat = this.dragStartBeat - dx / pxPerBeat;
    const maxBeat = Math.min(this.prepared.score.total_beats, this.lastVerseEndBeat);
    const clamped = Math.max(0, Math.min(maxBeat, rawBeat));
    this.scrubPreviewBeat = clamped;
    this.onScrubStateChange?.(true, clamped);
    return clamped;
  }

  handlePointerUp(clientX: number, pointerId: number, localX?: number): number | null {
    if (this.pointerId !== pointerId || !this.prepared) return null;
    this.dirty = true;
    const dx = clientX - this.dragStartX;
    const wasDragging = this.isDragging || Math.abs(dx) >= DRAG_ACTIVATION_PX;
    this.pointerId = null;
    this.isDragging = false;
    const maxBeat = Math.min(this.prepared.score.total_beats, this.lastVerseEndBeat);

    if (!wasDragging) {
      this.onScrubStateChange?.(false, null);
      if (localX !== undefined && Number.isFinite(localX)) {
        const tappedBeat = this.screenXToBeat(localX, this.dragStartBeat);
        const clampedTap = Math.max(0, Math.min(maxBeat, tappedBeat));
        const snappedTap = Math.min(maxBeat, findMagneticSnapBeat(clampedTap, this.prepared.score));
        if (Math.abs(snappedTap - this.dragStartBeat) >= 0.25) {
          this.clearInkAndHits();
          this.onSeek?.(snappedTap);
          return snappedTap;
        }
      }
      return null;
    }

    const pxPerBeat = computePixelsPerBeat(this.width);
    const rawBeat = this.dragStartBeat - dx / pxPerBeat;
    const clampedRaw = Math.max(0, Math.min(maxBeat, rawBeat));
    const snapped = Math.min(maxBeat, findMagneticSnapBeat(clampedRaw, this.prepared.score));
    this.clearInkAndHits();
    this.onScrubStateChange?.(false, null);
    this.onSeek?.(snapped);
    return snapped;
  }

  handlePointerCancel(pointerId: number): void {
    if (this.pointerId !== pointerId) return;
    this.dirty = true;
    this.pointerId = null;
    this.isDragging = false;
    this.onScrubStateChange?.(false, null);
  }

  screenXToBeat(screenX: number, currentBeat: number): number {
    const nowX = this.width * NOW_LINE_RATIO;
    const pxPerBeat = computePixelsPerBeat(this.width);
    return currentBeat + (screenX - nowX) / pxPerBeat;
  }

  midiToScreenY(
    midi: number,
    stageTop: number,
    stageBottom: number,
    minMidi: number,
    maxMidi: number,
  ): number {
    const span = Math.max(1, maxMidi - minMidi);
    const norm = (midi - minMidi) / span;
    return stageBottom - norm * (stageBottom - stageTop);
  }

  private notesOf(verse: number): PreparedScore | null {
    return this.ownVerses.get(verse) ?? this.shared;
  }

  render(state: PitchRollRenderState): void {
    const notes = this.notesOf(state.activeVerseNumber);
    if (notes !== this.prepared) {
      this.prepared = notes;
      this.dirty = true;
    }
    const nowTimeSec = state.nowTimeSec ?? 0;
    const dt =
      this.lastRenderTimeSec > 0 && nowTimeSec > this.lastRenderTimeSec
        ? Math.min(0.05, nowTimeSec - this.lastRenderTimeSec)
        : 0.016;
    // Keep the wall clock fresh even on skipped frames: pushPitchFrame() falls back to it.
    if (nowTimeSec > 0) {
      this.lastRenderTimeSec = nowTimeSec;
    }
    const live = this.overlayCtx;
    if (this.stripCtx && live) {
      this.renderLayered(state, this.stripCtx, live, nowTimeSec, dt);
      return;
    }
    // Single canvas (no strip attached): every layer composed onto the main canvas.
    const sigChanged = this.syncSignature(state);
    if (!sigChanged && !this.wantsFrame()) return;
    this.dirty = false;
    this.inkDirty = false;
    this.liveDirty = false;
    const beat = this.isDragging ? this.scrubPreviewBeat : state.currentBeat;
    const ctx = this.ctx;
    this.activeBeat = beat;
    if (this.prepared) {
      this.updateVerticalZoom(this.prepared, state.myPart, state.zoomMode, state.isPlaying);
    }
    this.renderBase(ctx, this.width, beat, state);
    if (this.prepared) {
      const theme = state.canvasTheme ?? LIGHT_STAGE_CANVAS_THEME;
      ctx.save();
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      this.renderInk(ctx, this.prepared, state, beat);
      this.moveMarker(theme, nowTimeSec, dt);
      this.syncFixed(state);
      this.drawFixed(ctx, theme);
      ctx.restore();
    }
    this.baseAnimating = state.isPlaying;
    this.liveAnimating = Number.isFinite(this.visualDisplayMidi);
  }

  /**
   * Draws the score timeline into `ctx` (`width` CSS px wide, positions relative to `beat`; active
   * and lead-in state from `this.activeBeat`). Trace, hits, Now line, orb, left-edge pills and the
   * count-in are separate passes (renderInk / moveMarker / drawFixed) so they can live on their
   * own layers.
   */
  private renderBase(
    ctx: Canvas2DContextLike,
    width: number,
    beat: number,
    state: PitchRollRenderState,
  ): void {
    const height = this.height;
    const dpr = this.dpr;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const theme = state.canvasTheme ?? LIGHT_STAGE_CANVAS_THEME;

    // Background fill adapted to light/dark sanctuary style
    ctx.fillStyle = theme.background;
    ctx.fillRect(0, 0, width, height);

    const prepared = this.prepared;
    if (!prepared) {
      ctx.restore();
      return;
    }

    const score = prepared.score;
    const scheme = state.palette ?? DEFAULT_PART_PALETTE;
    this.lastMyPart = state.myPart;

    const isMultiVerseStrophic = score.is_strophic && prepared.sortedVerseNumbers.length > 1;
    const verseIdx = prepared.sortedVerseNumbers.indexOf(state.activeVerseNumber);
    const isFinalVerse =
      !isMultiVerseStrophic ||
      verseIdx === -1 ||
      verseIdx >= prepared.sortedVerseNumbers.length - 1;
    const hasAmenCoda =
      isMultiVerseStrophic && prepared.amenCodaStartBeat < score.total_beats - 0.1;
    const isSkippingAmenOnThisVerse = hasAmenCoda && !isFinalVerse;
    const verseEndBeat = isSkippingAmenOnThisVerse
      ? Math.max(0.5, prepared.amenCodaStartBeat)
      : score.total_beats;
    this.lastVerseEndBeat = verseEndBeat;

    // Seamless next-verse & previous-verse loop geometry (omits non-final Amen bar entirely)
    const canWrapVerses = !state.loop && (isMultiVerseStrophic || Boolean(state.loopSong));
    let nextVerseNumber: number | null = null;
    if (canWrapVerses) {
      if (isMultiVerseStrophic && !isFinalVerse) {
        nextVerseNumber = prepared.sortedVerseNumbers[verseIdx + 1] ?? null;
      } else if (state.loopSong) {
        nextVerseNumber = prepared.firstVerseNumber;
      }
    }
    const nextVerseEndBeat =
      nextVerseNumber !== null && hasAmenCoda && nextVerseNumber < prepared.lastVerseNumber
        ? Math.max(0.5, prepared.amenCodaStartBeat)
        : score.total_beats;

    let prevVerseNumber: number | null = null;
    if (canWrapVerses) {
      if (isMultiVerseStrophic && verseIdx > 0) {
        prevVerseNumber = prepared.sortedVerseNumbers[verseIdx - 1] ?? null;
      } else if (state.loopSong) {
        prevVerseNumber = prepared.lastVerseNumber;
      }
    }
    const prevVerseEndBeat =
      prevVerseNumber !== null && hasAmenCoda && prevVerseNumber < prepared.lastVerseNumber
        ? Math.max(0.5, prepared.amenCodaStartBeat)
        : score.total_beats;

    // Smooth vertical range: lerped once per frame by render()
    const minMidi = this.currentMinMidi;
    const maxMidi = this.currentMaxMidi;

    const hasLyricRail = this.hasVisibleLyricRail(score, state.activeVerseNumber);
    const stageTop = TOP_MARKER_BAND;
    const stageBottom = hasLyricRail ? height - LYRIC_RAIL_HEIGHT : height - 10;
    const stageHeight = Math.max(40, stageBottom - stageTop);
    this.geoStageTop = stageTop;
    this.geoStageBottom = stageBottom;
    const pxPerSemitone = stageHeight / Math.max(1, maxMidi - minMidi);
    const nowX = this.width * NOW_LINE_RATIO;
    const pxPerBeat = computePixelsPerBeat(this.width);
    const leftBeat = beat - nowX / pxPerBeat;
    const rightBeat = beat + (width - nowX) / pxPerBeat;
    const showPrevWrap = prevVerseNumber !== null && leftBeat < -1e-4;
    const showNextWrap = nextVerseNumber !== null && rightBeat > verseEndBeat + 1e-4;

    // 1. Active A-B / Phrase loop warm wash
    if (state.loop) {
      const lx0 = Math.max(0, nowX + (state.loop.startBeat - beat) * pxPerBeat);
      const lx1 = Math.min(width, nowX + (state.loop.endBeat - beat) * pxPerBeat);
      if (lx1 > lx0) {
        ctx.fillStyle = theme.loopWash;
        ctx.fillRect(lx0, stageTop, lx1 - lx0, stageHeight);
        ctx.strokeStyle = theme.loopBorder;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(lx0, stageTop);
        ctx.lineTo(lx0, stageBottom);
        ctx.moveTo(lx1, stageTop);
        ctx.lineTo(lx1, stageBottom);
        ctx.stroke();
      }
    }

    // 2. Diatonic scale grid lines (Do & Sol firmer anchors)
    this.renderDiatonicGridLines(ctx, score, theme, width, stageTop, stageBottom, minMidi, maxMidi);

    // 3. Pickup-aware measure barlines & beat ticks (seamlessly wrapped across verse boundaries)
    this.visibleBarCount = 0;
    if (showPrevWrap) {
      this.renderMeasureGridLines(
        ctx,
        score,
        theme,
        beat,
        nowX,
        pxPerBeat,
        leftBeat,
        rightBeat,
        stageTop,
        stageBottom,
        -prevVerseEndBeat,
        prevVerseEndBeat,
        true,
      );
    }
    this.renderMeasureGridLines(
      ctx,
      score,
      theme,
      beat,
      nowX,
      pxPerBeat,
      leftBeat,
      rightBeat,
      stageTop,
      stageBottom,
      0,
      verseEndBeat,
      false,
    );
    if (showNextWrap) {
      const seamX = nowX + (verseEndBeat - beat) * pxPerBeat;
      ctx.strokeStyle = theme.brass;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(seamX, stageTop);
      ctx.lineTo(seamX, stageBottom);
      ctx.stroke();
      this.renderMeasureGridLines(
        ctx,
        score,
        theme,
        beat,
        nowX,
        pxPerBeat,
        leftBeat,
        rightBeat,
        stageTop,
        stageBottom,
        verseEndBeat,
        nextVerseEndBeat,
        false,
      );
    }

    // 4. Phrase markers along top band (with upcoming Verse N marker on verse wrap, never non-final Amen)
    if (showPrevWrap) {
      this.renderPhraseMarkers(
        ctx,
        prepared,
        theme,
        beat,
        nowX,
        pxPerBeat,
        leftBeat,
        rightBeat,
        -1,
        -prevVerseEndBeat,
        prevVerseEndBeat,
        null,
      );
    }
    this.renderPhraseMarkers(
      ctx,
      prepared,
      theme,
      beat,
      nowX,
      pxPerBeat,
      leftBeat,
      rightBeat,
      state.activePhraseIndex,
      0,
      verseEndBeat,
      null,
    );
    if (showNextWrap && nextVerseNumber !== null) {
      this.renderPhraseMarkers(
        ctx,
        prepared,
        theme,
        beat,
        nowX,
        pxPerBeat,
        leftBeat,
        rightBeat,
        -1,
        verseEndBeat,
        nextVerseEndBeat,
        nextVerseNumber,
      );
    }

    // Clip pitch area for notes, trace & haloed stage labels
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, stageTop, width, stageHeight);
    ctx.clip();

    // 5. Other SATB voices softly tinted by voice part (seamlessly wrapped into next verse)
    const prevScore = (this.notesOf(prevVerseNumber ?? state.activeVerseNumber) ?? prepared).score;
    const nextScore = (this.notesOf(nextVerseNumber ?? state.activeVerseNumber) ?? prepared).score;
    if (showPrevWrap) {
      this.renderOtherVoices(
        ctx,
        prevScore,
        state.myPart,
        state.audibleParts,
        scheme,
        beat,
        nowX,
        pxPerBeat,
        leftBeat,
        rightBeat,
        stageTop,
        stageBottom,
        minMidi,
        maxMidi,
        pxPerSemitone,
        -prevVerseEndBeat,
        prevVerseEndBeat,
      );
    }
    this.renderOtherVoices(
      ctx,
      score,
      state.myPart,
      state.audibleParts,
      scheme,
      beat,
      nowX,
      pxPerBeat,
      leftBeat,
      rightBeat,
      stageTop,
      stageBottom,
      minMidi,
      maxMidi,
      pxPerSemitone,
      0,
      verseEndBeat,
    );
    if (showNextWrap) {
      this.renderOtherVoices(
        ctx,
        nextScore,
        state.myPart,
        state.audibleParts,
        scheme,
        beat,
        nowX,
        pxPerBeat,
        leftBeat,
        rightBeat,
        stageTop,
        stageBottom,
        minMidi,
        maxMidi,
        pxPerSemitone,
        verseEndBeat,
        nextVerseEndBeat,
      );
    }

    // 6. My part, wrapped into the neighbouring verses
    const drawMyPart = (verse: SongScore, beatOffset: number, endBeat: number) =>
      this.renderMyPart(
        ctx,
        getPartNotes(verse, state.myPart),
        state.myPart,
        scheme,
        theme,
        beat,
        nowX,
        pxPerBeat,
        leftBeat,
        rightBeat,
        beatOffset,
        endBeat,
        beatOffset === 0,
      );
    if (showPrevWrap) drawMyPart(prevScore, -prevVerseEndBeat, prevVerseEndBeat);
    drawMyPart(score, 0, verseEndBeat);
    if (showNextWrap) drawMyPart(nextScore, verseEndBeat, nextVerseEndBeat);

    // 7. Bar numbers above the notes
    this.renderBarNumbers(ctx, theme, stageTop);

    ctx.restore();

    // 9. Syllable-synced lyrics rail seamlessly looping into the upcoming verse
    if (hasLyricRail) {
      this.renderLyricRail(
        ctx,
        prepared,
        theme,
        state.activeVerseNumber,
        beat,
        nowX,
        pxPerBeat,
        leftBeat,
        rightBeat,
        width,
        stageBottom,
        verseEndBeat,
        showPrevWrap ? prevVerseNumber : null,
        prevVerseEndBeat,
        showNextWrap ? nextVerseNumber : null,
        nextVerseEndBeat,
      );
    }

    ctx.restore();
  }

  private computeTargetZoomBounds(
    prepared: PreparedScore,
    myPart: PartName,
    zoomMode: PitchZoomMode,
  ): void {
    const min = zoomMode === "full-satb" ? prepared.satbMinMidi : prepared.partMinMidi[myPart];
    const max = zoomMode === "full-satb" ? prepared.satbMaxMidi : prepared.partMaxMidi[myPart];
    let paddedMin = min - 2;
    let paddedMax = max + 2;
    const minSpan =
      zoomMode === "full-satb" ? MIN_FULL_SATB_SPAN_SEMITONES : MIN_MY_PART_SPAN_SEMITONES;
    const span = paddedMax - paddedMin;
    if (span < minSpan) {
      const extra = (minSpan - span) / 2;
      paddedMin -= extra;
      paddedMax += extra;
    }
    this.targetMinMidi = paddedMin;
    this.targetMaxMidi = paddedMax;
  }

  private updateVerticalZoom(
    prepared: PreparedScore,
    myPart: PartName,
    zoomMode: PitchZoomMode,
    isPlaying: boolean,
  ): void {
    this.computeTargetZoomBounds(prepared, myPart, zoomMode);

    if (!this.hasZoomTarget || !isPlaying) {
      this.currentMinMidi = this.targetMinMidi;
      this.currentMaxMidi = this.targetMaxMidi;
      this.hasZoomTarget = true;
      return;
    }

    const alpha = 0.18;
    this.currentMinMidi += (this.targetMinMidi - this.currentMinMidi) * alpha;
    this.currentMaxMidi += (this.targetMaxMidi - this.currentMaxMidi) * alpha;
    if (Math.abs(this.targetMinMidi - this.currentMinMidi) < 0.02) {
      this.currentMinMidi = this.targetMinMidi;
    }
    if (Math.abs(this.targetMaxMidi - this.currentMaxMidi) < 0.02) {
      this.currentMaxMidi = this.targetMaxMidi;
    }
  }

  private renderDiatonicGridLines(
    ctx: Canvas2DContextLike,
    score: SongScore,
    theme: StageCanvasTheme,
    width: number,
    stageTop: number,
    stageBottom: number,
    minMidi: number,
    maxMidi: number,
  ): void {
    const tonicPc = ((score.key_tonic_pc % 12) + 12) % 12;
    const fifthPc = (tonicPc + 7) % 12;
    const low = Math.max(0, Math.ceil(minMidi));
    const high = Math.min(127, Math.floor(maxMidi));
    let count = 0;

    for (let midi = low; midi <= high; midi++) {
      const pc = ((midi % 12) + 12) % 12;
      if (this.diatonicPcMask[pc] !== 1) continue;
      this.gridMidis[count] = midi;
      this.gridRoles[count] = pc === tonicPc ? 1 : pc === fifthPc ? 2 : 0;
      count += 1;
    }
    this.gridCount = count;

    for (let i = 0; i < this.gridCount; i++) {
      const midi = this.gridMidis[i] ?? 60;
      const role = this.gridRoles[i] ?? 0;
      const y = this.midiToScreenY(midi, stageTop, stageBottom, minMidi, maxMidi);

      if (role === 1) {
        ctx.strokeStyle = theme.gridTonic;
        ctx.lineWidth = 1.3;
      } else if (role === 2) {
        ctx.strokeStyle = theme.gridFifth;
        ctx.lineWidth = 1.1;
      } else {
        ctx.strokeStyle = theme.gridScale;
        ctx.lineWidth = 1;
      }

      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }
  }

  private renderMeasureGridLines(
    ctx: Canvas2DContextLike,
    score: SongScore,
    theme: StageCanvasTheme,
    beat: number,
    nowX: number,
    pxPerBeat: number,
    leftBeat: number,
    rightBeat: number,
    stageTop: number,
    stageBottom: number,
    beatOffset: number,
    cycleMaxBeat: number,
    skipEndBoundary: boolean,
  ): void {
    const pickup = Math.max(0, score.pickup_beats);
    const minBeat = Math.max(0, leftBeat - beatOffset);
    const maxBeat = Math.min(cycleMaxBeat, rightBeat - beatOffset);
    if (maxBeat < minBeat - 1e-6) return;

    // Pickup-offset measure barlines
    ctx.strokeStyle = theme.measureLine;
    ctx.lineWidth = 1.25;

    if (pickup > 0 && minBeat <= 0 && maxBeat >= 0) {
      const x0 = nowX + (beatOffset - beat) * pxPerBeat;
      ctx.beginPath();
      ctx.moveTo(x0, stageTop);
      ctx.lineTo(x0, stageBottom);
      ctx.stroke();
    }

    let barCount = this.visibleBarCount;
    const barLimit = skipEndBoundary ? cycleMaxBeat - 1e-4 : maxBeat + 1e-6;
    for (let idx = 0; ; idx++) {
      const mb = barStartBeat(score, idx);
      if (mb > maxBeat + 1e-6 || mb > barLimit) break;
      if (mb < minBeat - 1e-6) continue;
      const x = nowX + (mb + beatOffset - beat) * pxPerBeat;
      ctx.beginPath();
      ctx.moveTo(x, stageTop);
      ctx.lineTo(x, stageBottom);
      ctx.stroke();

      const measureNumber = idx + 1;
      if (measureNumber < MEASURE_LABELS.length && barCount < this.visibleBarX.length) {
        this.visibleBarX[barCount] = x;
        this.visibleBarNums[barCount] = measureNumber;
        barCount += 1;
      }
    }
    this.visibleBarCount = barCount;
  }

  private renderBarNumbers(
    ctx: Canvas2DContextLike,
    theme: StageCanvasTheme,
    stageTop: number,
  ): void {
    ctx.font = "500 10px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillStyle = theme.inkMuted;
    for (let i = 0; i < this.visibleBarCount; i++) {
      const label = MEASURE_LABELS[this.visibleBarNums[i] ?? 0];
      if (label) ctx.fillText(label, (this.visibleBarX[i] ?? 0) + 5, stageTop + 8.5);
    }
  }

  /** Left-edge note names on tonic & fifth anchor lines (zero solfège). */
  private renderNoteNames(
    ctx: Canvas2DContextLike,
    theme: StageCanvasTheme,
    stageTop: number,
    stageBottom: number,
    minMidi: number,
    maxMidi: number,
  ): void {
    ctx.font = "500 10px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    const minLabelY = stageTop + 22;
    const maxLabelY = stageBottom - 9;
    for (let i = 0; i < this.gridCount; i++) {
      const role = this.gridRoles[i] ?? 0;
      if (role !== 1 && role !== 2) continue;
      const midi = this.gridMidis[i] ?? 60;
      const y = this.midiToScreenY(midi, stageTop, stageBottom, minMidi, maxMidi);
      const labelY = Math.max(minLabelY, Math.min(maxLabelY, y - 7));
      const label = MIDI_LABELS[midi] ?? "";
      if (!label) continue;

      ctx.fillStyle = role === 1 ? theme.slate : theme.brass;
      ctx.fillText(label, 6, labelY);
    }
  }

  private renderPhraseMarkers(
    ctx: Canvas2DContextLike,
    prepared: PreparedScore,
    theme: StageCanvasTheme,
    beat: number,
    nowX: number,
    pxPerBeat: number,
    leftBeat: number,
    rightBeat: number,
    activePhraseIndex: number,
    beatOffset: number,
    cycleMaxBeat: number,
    upcomingVerseNumber: number | null,
  ): void {
    const starts = prepared.phraseStarts;
    const labels = prepared.phraseLabels;
    ctx.font = "600 11px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";

    // Draw upcoming "Verse N" anchor right at the verse-loop seam
    if (upcomingVerseNumber !== null && beatOffset >= leftBeat - 4 && beatOffset <= rightBeat) {
      const seamX = nowX + (beatOffset - beat) * pxPerBeat;
      const verseLabel =
        VERSE_MARKER_LABELS[upcomingVerseNumber] ??
        (upcomingVerseNumber > 0 ? `Verse ${upcomingVerseNumber}` : "");
      if (verseLabel) {
        ctx.strokeStyle = theme.brass;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(seamX, 2);
        ctx.lineTo(seamX, TOP_MARKER_BAND - 2);
        ctx.stroke();

        ctx.fillStyle = theme.brass;
        ctx.fillText(verseLabel, seamX + 5, TOP_MARKER_BAND * 0.5);
      }
    }

    const goldStroke = theme.isDark ? GOLD_STROKE_DARK : GOLD_STROKE_LIGHT;
    const isCurrentCycle = beatOffset === 0;
    for (let i = 0; i < starts.length; i++) {
      const startBeat = starts[i] ?? 0;
      const label = labels[i];
      if (!label) continue;
      if (startBeat >= cycleMaxBeat - 1e-4) continue;
      // Avoid overwriting the "Verse N" seam label at beat 0 of the upcoming cycle
      if (upcomingVerseNumber !== null && startBeat < 0.5) continue;
      const shiftedBeat = startBeat + beatOffset;
      if (shiftedBeat < leftBeat - 4 || shiftedBeat > rightBeat) continue;
      const x = nowX + (shiftedBeat - beat) * pxPerBeat;
      const isActive = isCurrentCycle && i === activePhraseIndex;
      const phraseIdx = prepared.score.phrases[i]?.index ?? i;
      const isGolden =
        isCurrentCycle &&
        phraseIdx >= 0 &&
        phraseIdx < this.goldenPhrases.length &&
        this.goldenPhrases[phraseIdx] === 1;

      ctx.strokeStyle = isGolden ? goldStroke : isActive ? theme.brass : theme.border;
      ctx.lineWidth = isActive || isGolden ? 1.5 : 1;
      ctx.beginPath();
      ctx.moveTo(x, 2);
      ctx.lineTo(x, TOP_MARKER_BAND - 2);
      ctx.stroke();

      ctx.fillStyle = isGolden ? goldStroke : isActive ? theme.brass : theme.inkMuted;
      ctx.fillText(label, x + 5, TOP_MARKER_BAND * 0.5);
    }
  }

  private renderOtherVoices(
    ctx: Canvas2DContextLike,
    score: SongScore,
    myPart: PartName,
    audibleParts: VoiceToggleMap,
    scheme: PartPaletteScheme,
    beat: number,
    nowX: number,
    pxPerBeat: number,
    leftBeat: number,
    rightBeat: number,
    stageTop: number,
    stageBottom: number,
    minMidi: number,
    maxMidi: number,
    pxPerSemitone: number,
    beatOffset: number,
    cycleMaxBeat: number,
  ): void {
    const ribbonHeight = Math.max(5, Math.min(12, pxPerSemitone * 0.48));
    const halfH = ribbonHeight * 0.5;

    for (let p = 0; p < PART_NAMES.length; p++) {
      const part = PART_NAMES[p];
      if (!part || part === myPart) continue;
      const notes = getPartNotes(score, part);
      const isAudible = audibleParts[part];
      const baseAlpha = isAudible ? 0.28 : 0.1;
      const partColor = getPartColors(part, scheme).otherFill;

      for (let i = 0; i < notes.length; i++) {
        const note = notes[i];
        if (!note || note.start_beat >= cycleMaxBeat - 1e-4) continue;
        const noteEnd = Math.min(cycleMaxBeat, note.start_beat + note.duration_beat);
        const dur = noteEnd - note.start_beat;
        if (dur <= 1e-4) continue;
        const shiftedStart = note.start_beat + beatOffset;
        const shiftedEnd = noteEnd + beatOffset;
        if (shiftedEnd < leftBeat || shiftedStart > rightBeat) continue;

        const x = nowX + (shiftedStart - beat) * pxPerBeat;
        const w = Math.max(4, dur * pxPerBeat - 1.5);
        const outHigh = note.midi > maxMidi - 0.3;
        const outLow = note.midi < minMidi + 0.3;

        if (outHigh || outLow) {
          // Soft edge-fade when outside current zoom window
          const edgeY = outHigh ? stageTop + 3 : stageBottom - 6;
          ctx.globalAlpha = baseAlpha * 0.5;
          ctx.fillStyle = partColor;
          ctx.fillRect(x, edgeY, w, 3);
        } else {
          const cy = this.midiToScreenY(note.midi, stageTop, stageBottom, minMidi, maxMidi);
          ctx.globalAlpha = baseAlpha;
          ctx.fillStyle = partColor;
          drawRoundedBar(ctx, x, cy - halfH, w, ribbonHeight, halfH);
          ctx.fill();
        }
      }
    }
    ctx.globalAlpha = 1;
  }

  /** Vertical height of a note is the in-tune pocket (±40¢). */
  private pocketHeight(): number {
    const span = Math.max(1, this.currentMaxMidi - this.currentMinMidi);
    const pxPerSemitone = Math.max(40, this.geoStageBottom - this.geoStageTop) / span;
    return Math.max(12, pxPerSemitone * ((CHORAL_POCKET_CENTS * 2) / 100));
  }

  private renderMyPart(
    ctx: Canvas2DContextLike,
    notes: readonly NoteEvent[],
    myPart: PartName,
    scheme: PartPaletteScheme,
    theme: StageCanvasTheme,
    beat: number,
    nowX: number,
    pxPerBeat: number,
    leftBeat: number,
    rightBeat: number,
    beatOffset: number,
    cycleMaxBeat: number,
    allowActive: boolean,
  ): void {
    const height = this.pocketHeight();
    const radius = Math.min(8, height * 0.35);
    const colors = getPartColors(myPart, scheme);
    const gold = theme.isDark ? GOLD_FILL_DARK : GOLD_FILL_LIGHT;

    for (let i = 0; i < notes.length; i++) {
      const note = notes[i];
      if (!note || note.start_beat >= cycleMaxBeat - 1e-4) continue;
      const dur = Math.min(cycleMaxBeat, note.start_beat + note.duration_beat) - note.start_beat;
      if (dur <= 1e-4) continue;
      const start = note.start_beat + beatOffset;
      if (start + dur < leftBeat || start > rightBeat) continue;

      const x = nowX + (start - beat) * pxPerBeat;
      // The gap before a fresh attack separates repeated notes on one pitch.
      const w = Math.max(4, dur * pxPerBeat - (note.articulated ? 2.5 : 0));
      const cy = this.midiToScreenY(
        note.midi,
        this.geoStageTop,
        this.geoStageBottom,
        this.currentMinMidi,
        this.currentMaxMidi,
      );
      // Light the note a breath early so the entrance is no surprise.
      const isActive =
        allowActive && this.activeBeat >= start - LEAD_IN_BEATS && this.activeBeat <= start + dur;
      drawRoundedBar(ctx, x, cy - height * 0.5, w, height, radius);
      ctx.fillStyle =
        allowActive && this.isPhraseGolden(note.phrase_index)
          ? gold
          : isActive
            ? colors.ribbonActiveFill
            : colors.ribbonFill;
      ctx.fill();
    }
  }

  /** Fills each note green as far as it was sung in tune. */
  private renderHits(
    ctx: Canvas2DContextLike,
    prepared: PreparedScore,
    myPart: PartName,
    theme: StageCanvasTheme,
    beat: number,
    nowX: number,
    pxPerBeat: number,
    leftBeat: number,
  ): void {
    const notes = getPartNotes(prepared.score, myPart);
    const hitEnds = prepared.partNoteHitEndBeats[myPart];
    const height = this.pocketHeight();
    const radius = Math.min(8, height * 0.35);
    ctx.fillStyle = theme.sage;
    ctx.globalAlpha = theme.isDark ? 0.6 : 0.5;
    for (let i = 0; i < notes.length; i++) {
      const note = notes[i];
      if (!note || note.start_beat > beat + 0.1) break;
      const hitEnd = hitEnds[i] ?? -1;
      if (hitEnd < leftBeat || hitEnd <= note.start_beat + 0.01) continue;
      const cy = this.midiToScreenY(
        note.midi,
        this.geoStageTop,
        this.geoStageBottom,
        this.currentMinMidi,
        this.currentMaxMidi,
      );
      const full = Math.max(4, note.duration_beat * pxPerBeat - (note.articulated ? 2.5 : 0));
      const w = Math.min(full, Math.max(4, (hitEnd - note.start_beat) * pxPerBeat));
      const x = nowX + (note.start_beat - beat) * pxPerBeat;
      drawRoundedBar(ctx, x, cy - height * 0.5, w, height, radius);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  /** The sung line, drawn as one path per run of equal colour so a frame costs a few strokes. */
  private renderVocalTrace(
    ctx: Canvas2DContextLike,
    theme: StageCanvasTheme,
    beat: number,
    nowX: number,
    pxPerBeat: number,
    leftBeat: number,
  ): void {
    const top = this.geoStageTop + 10;
    const bottom = this.geoStageBottom - 10;
    const start = this.traceHead - this.traceCount + TRACE_CAPACITY;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.lineWidth = 4.4;
    let color = "";
    let alpha = 0;
    let prevX = 0;
    let prevY = 0;
    let midX = 0;
    let midY = 0;
    let prevBeat = Number.NEGATIVE_INFINITY;
    let cell = Number.NaN;
    let open = false;

    for (let k = 0; k < this.traceCount; k++) {
      const idx = (start + k) % TRACE_CAPACITY;
      const tb = this.traceBeat[idx] ?? 0;
      const midi = this.traceMidi[idx] ?? Number.NaN;
      if (tb < leftBeat - 0.5 || tb > beat + 0.08 || !Number.isFinite(midi)) {
        if (open) ctx.stroke();
        open = false;
        continue;
      }
      const x = nowX + (tb - beat) * pxPerBeat;
      // Readings arrive every half pixel or so. Keep one per two-pixel cell of the score, so the
      // same readings survive as the trace scrolls.
      const nextCell = Math.floor((tb * pxPerBeat) / 2);
      if (open && nextCell === cell && k + 1 < this.traceCount) continue;
      cell = nextCell;
      const y = Math.max(
        top,
        Math.min(
          bottom,
          this.midiToScreenY(
            midi,
            this.geoStageTop,
            this.geoStageBottom,
            this.currentMinMidi,
            this.currentMaxMidi,
          ),
        ),
      );
      const uncertain = this.traceZone[idx] === TRACE_BREAK_ZONE;
      const nextColor = centsToGradientColor(
        Math.round((this.traceCents[idx] ?? Number.NaN) / 10) * 10,
        uncertain,
        theme.isDark,
      );
      // The wake fades towards the left edge in eight steps.
      const nextAlpha =
        (uncertain ? 0.55 : 0.92) *
        Math.max(0.125, Math.ceil(((tb - leftBeat) / (beat - leftBeat)) * 8) / 8);
      const joined = open && tb > prevBeat && tb - prevBeat <= MAX_TRACE_GAP_BEATS;
      if (joined) {
        midX = (prevX + x) * 0.5;
        midY = (prevY + y) * 0.5;
        ctx.quadraticCurveTo(prevX, prevY, midX, midY);
      }
      if (!joined || nextColor !== color || nextAlpha !== alpha) {
        if (open) ctx.stroke();
        color = nextColor;
        alpha = nextAlpha;
        ctx.strokeStyle = color;
        ctx.globalAlpha = Math.min(1, alpha);
        ctx.beginPath();
        ctx.moveTo(joined ? midX : x, joined ? midY : y);
        // A lone reading still shows as a dot.
        if (!joined) ctx.lineTo(x + 0.01, y);
        open = true;
      }
      prevX = x;
      prevY = y;
      prevBeat = tb;
    }
    if (open) ctx.stroke();
    ctx.globalAlpha = 1;
  }

  /** Glides the marker to the sung pitch. */
  private moveMarker(theme: StageCanvasTheme, nowTimeSec: number, dt: number): void {
    const ageSec =
      this.latestFrameTimeSec >= 0 && nowTimeSec > 0
        ? Math.max(0, nowTimeSec - this.latestFrameTimeSec)
        : 0;
    if (!Number.isFinite(this.latestDisplayMidi) || ageSec > 0.55) {
      if (this.marker && !this.marker.hidden) this.marker.hidden = true;
      this.visualDisplayMidi = Number.NaN;
      this.visualCents = Number.NaN;
      return;
    }
    const fade = ageSec <= 0.28 ? 1 : Math.max(0, 1 - (ageSec - 0.28) / 0.27);
    const uncertain = this.latestZone === TRACE_BREAK_ZONE || this.latestIsBleedUncertain;
    const hasTarget =
      !uncertain && Number.isFinite(this.latestTargetMidi) && Number.isFinite(this.latestCents);

    // Frame-rate-independent glide: calm on steady holds (45ms), instant on steps. The median has
    // already confirmed large steps, and a slow glide would draw pitches that were never sung.
    const safeDt = Math.max(0.004, dt);
    if (!Number.isFinite(this.visualDisplayMidi)) {
      this.visualDisplayMidi = this.latestDisplayMidi;
    } else {
      const delta = this.latestDisplayMidi - this.visualDisplayMidi;
      const size = Math.abs(delta);
      const tau = 0.045 - 0.029 * Math.max(0, (size - 0.3) / 0.55);
      this.visualDisplayMidi += delta * (size >= 0.85 ? 1 : 1 - Math.exp(-safeDt / tau));
    }
    if (!hasTarget) this.visualCents = Number.NaN;
    else if (!Number.isFinite(this.visualCents)) this.visualCents = this.latestCents;
    else
      this.visualCents += (this.latestCents - this.visualCents) * (1 - Math.exp(-safeDt / 0.055));

    const top = this.geoStageTop + 14;
    const bottom = this.geoStageBottom - 14;
    const rawY = this.midiToScreenY(
      this.visualDisplayMidi,
      this.geoStageTop,
      this.geoStageBottom,
      this.currentMinMidi,
      this.currentMaxMidi,
    );
    const y = Math.max(top, Math.min(bottom, rawY));
    const color = centsToGradientColor(
      hasTarget ? this.visualCents : this.latestCents,
      uncertain,
      theme.isDark,
    );

    const marker = this.marker;
    if (marker) {
      if (marker.hidden) marker.hidden = false;
      const style = marker.style;
      style.transform = `translate3d(0,${y.toFixed(1)}px,0)`;
      const opacity = String(fade);
      // Every style write costs a style recalculation, so skip the ones that repeat.
      if (this.markerColor !== color) {
        this.markerColor = color;
        style.color = color;
        style.borderColor = theme.background;
      }
      if (style.opacity !== opacity) style.opacity = opacity;
      const below = String(y < 44);
      if (this.octaveShown && marker.dataset.below !== below) marker.dataset.below = below;
    }
  }

  private hasVisibleLyricRail(score: SongScore, activeVerseNumber: number): boolean {
    if (!score.lyrics_enabled || this.height < 165) return false;
    const prepared = this.prepared;
    if (prepared?.verses.get(activeVerseNumber)?.texts.length) {
      return true;
    }
    for (let i = 0; i < score.phrases.length; i++) {
      if (score.phrases[i]?.caption) return true;
    }
    return false;
  }

  private renderVerseSyllables(
    ctx: Canvas2DContextLike,
    verse: PreparedVerse,
    theme: StageCanvasTheme,
    beat: number,
    nowX: number,
    pxPerBeat: number,
    leftBeat: number,
    rightBeat: number,
    width: number,
    cy: number,
    beatOffset: number,
    cycleMaxBeat: number,
    allowActiveHighlight: boolean,
    initialPrevRightEdge: number,
  ): number {
    let prevRightEdge = initialPrevRightEdge;

    for (let i = 0; i < verse.texts.length; i++) {
      const sb = verse.startBeats[i] ?? 0;
      if (sb >= cycleMaxBeat - 1e-4) continue;
      const eb = Math.min(cycleMaxBeat, verse.endBeats[i] ?? sb + 1);
      const shiftedStart = sb + beatOffset;
      const shiftedEnd = eb + beatOffset;
      if (shiftedStart < leftBeat - 2 || shiftedStart > rightBeat + 1) continue;

      const text = verse.texts[i] ?? "";
      const activeBeat = this.activeBeat;
      const isActive =
        allowActiveHighlight && activeBeat >= shiftedStart && activeBeat < shiftedEnd;
      ctx.font = isActive
        ? "700 17px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"
        : "500 16px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";

      const rawX = nowX + (shiftedStart - beat) * pxPerBeat;
      const widthCache = isActive ? verse.activeWidths : verse.inactiveWidths;
      let textWidth = widthCache[i] ?? 0;
      if (textWidth <= 0) {
        textWidth = ctx.measureText(text).width;
        widthCache[i] = textWidth;
      }
      const gapPx = i > 0 && verse.hyphenNext[i - 1] === 1 ? 2 : 7;
      const drawX = Math.max(rawX, prevRightEdge + gapPx);

      if (drawX > width + 24) continue;
      if (drawX + textWidth < -12) {
        prevRightEdge = drawX + textWidth;
        continue;
      }

      if (isActive) {
        drawRoundedBar(ctx, drawX - 5, cy - 13, textWidth + 10, 26, 6);
        ctx.fillStyle = theme.lyricHighlightBg;
        ctx.fill();
        ctx.fillStyle = theme.ink;
      } else {
        ctx.fillStyle = shiftedStart < activeBeat ? theme.inkMuted : theme.ink;
      }

      ctx.fillText(text, drawX, cy);
      prevRightEdge = drawX + textWidth;
    }

    return prevRightEdge;
  }

  private renderLyricRail(
    ctx: Canvas2DContextLike,
    prepared: PreparedScore,
    theme: StageCanvasTheme,
    activeVerseNumber: number,
    beat: number,
    nowX: number,
    pxPerBeat: number,
    leftBeat: number,
    rightBeat: number,
    width: number,
    stageBottom: number,
    verseEndBeat: number,
    prevVerseNumber: number | null,
    prevVerseEndBeat: number,
    nextVerseNumber: number | null,
    nextVerseEndBeat: number,
  ): void {
    const railY = stageBottom;
    ctx.fillStyle = theme.linen;
    ctx.fillRect(0, railY, width, LYRIC_RAIL_HEIGHT);
    ctx.strokeStyle = theme.border;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, railY);
    ctx.lineTo(width, railY);
    ctx.stroke();

    const verse = prepared.verses.get(activeVerseNumber) ?? prepared.firstVerse;
    if (verse && verse.texts.length > 0) {
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      const cy = railY + LYRIC_RAIL_HEIGHT * 0.5;
      let prevRightEdge = -100;

      if (prevVerseNumber !== null) {
        const prevVerse = prepared.verses.get(prevVerseNumber);
        if (prevVerse && prevVerse.texts.length > 0) {
          prevRightEdge = this.renderVerseSyllables(
            ctx,
            prevVerse,
            theme,
            beat,
            nowX,
            pxPerBeat,
            leftBeat,
            rightBeat,
            width,
            cy,
            -prevVerseEndBeat,
            prevVerseEndBeat,
            false,
            prevRightEdge,
          );
          prevRightEdge += 8;
        }
      }

      prevRightEdge = this.renderVerseSyllables(
        ctx,
        verse,
        theme,
        beat,
        nowX,
        pxPerBeat,
        leftBeat,
        rightBeat,
        width,
        cy,
        0,
        verseEndBeat,
        true,
        prevRightEdge,
      );

      if (nextVerseNumber !== null) {
        const nextVerse = prepared.verses.get(nextVerseNumber);
        const seamX = nowX + (verseEndBeat - beat) * pxPerBeat;
        if (seamX >= 0 && seamX <= width) {
          ctx.strokeStyle = theme.brass;
          ctx.lineWidth = 1.25;
          ctx.globalAlpha = 0.55;
          ctx.beginPath();
          ctx.moveTo(seamX, railY + 9);
          ctx.lineTo(seamX, railY + LYRIC_RAIL_HEIGHT - 9);
          ctx.stroke();
          ctx.globalAlpha = 1;
        }
        if (nextVerse && nextVerse.texts.length > 0) {
          this.renderVerseSyllables(
            ctx,
            nextVerse,
            theme,
            beat,
            nowX,
            pxPerBeat,
            leftBeat,
            rightBeat,
            width,
            cy,
            verseEndBeat,
            nextVerseEndBeat,
            false,
            Math.max(prevRightEdge + 10, seamX + 4),
          );
        }
      }
    }
    // No syllable anchors: phrase caption drawn by drawFixed.
  }
}
