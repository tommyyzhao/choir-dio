import {
  getPartNotes,
  type NoteEvent,
  PART_NAMES,
  type PartName,
  type ScaleMode,
  type SongScore,
  type VerseLyrics,
} from "../../shared/baml.js";
import {
  CHORAL_POCKET_CENTS,
  DRIFT_CENTS,
  getDiatonicPitchClasses,
  type LoopRange,
  midiToNoteName,
  type PitchFrame,
  type PitchZoomMode,
  type VoiceToggleMap,
} from "../../shared/player-contracts.js";
import { findAmenCodaStartBeat } from "../audio/engine.js";
import { DEFAULT_PART_PALETTE, getPartColors, type PartPaletteScheme } from "../theme/palettes.js";
import { LIGHT_STAGE_CANVAS_THEME, type StageCanvasTheme } from "../theme/styles.js";

export const NOW_LINE_RATIO = 0.28;
const LYRIC_RAIL_HEIGHT = 44;
const TOP_MARKER_BAND = 24;
const TRACE_CAPACITY = 2048;
const MAX_TRACE_GAP_BEATS = 0.35;
const TRACE_BREAK_ZONE = 3;
const MIN_MY_PART_SPAN_SEMITONES = 12;
const MIN_FULL_SATB_SPAN_SEMITONES = 16;
const DEFAULT_SNAP_THRESHOLD_BEATS = 0.45;
const DRAG_ACTIVATION_PX = 4;
const RMS_VISIBLE = 0.0015;
const LEAD_IN_BEATS = 0.35;
/** Half-width (CSS px) of the Now-line overlay; covers orb halo (<=29px) + now-line pulse. */
export const OVERLAY_HALF_WIDTH = 40;

// Sunlit-gold accents for completed Golden Phrases & sustained-streak motes (zero per-frame alloc)
const GOLD_FILL_LIGHT = "#D99B26";
const GOLD_FILL_DARK = "#F5C96B";
const GOLD_STROKE_LIGHT = "#B87E14";
const GOLD_STROKE_DARK = "#FFD97D";
const GOLD_BURST_OFFSET_X = new Float32Array([-12, 10, -6, 14, -15, 6, -3, 12]);
const GOLD_BURST_OFFSET_Y = new Float32Array([-22, -16, -6, 4, 14, 22, -26, 12]);
const GOLD_BURST_SIZES = new Float32Array([3.8, 3.2, 4.2, 3.4, 3.6, 3.0, 3.5, 4.0]);

// Choirdio sanctuary palette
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
  livePitchZone?: PitchFrame["zone"] | null;
  inPocketStreakSec?: number;
  micActive?: boolean;
  reducedMotion?: boolean;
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
export interface StripElementLike extends CanvasElementLike {
  style: { transform: string; width: string; visibility?: string };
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
const COUNT_IN_LABELS: readonly string[] = [
  "",
  "Breathe · 1",
  "Breathe · 2",
  "Breathe · 3",
  "Breathe · 4",
  "Breathe · 5",
  "Breathe · 6",
];
const MEASURE_LABELS: readonly string[] = Array.from({ length: 512 }, (_, idx) =>
  idx === 0 ? "" : String(idx),
);
const PHRASE_FALLBACK_LABELS: readonly string[] = Array.from(
  { length: 128 },
  (_, idx) => `P${idx + 1}`,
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
  const bpm = Math.max(1, score.beats_per_measure);
  const pickup = Math.max(0, score.pickup_beats);
  const clampedStart = Math.max(0, startBeat);
  const clampedEnd = Math.min(score.total_beats, endBeat);
  const result: MeasureBarline[] = [];

  if (pickup > 0 && clampedStart <= 0 && clampedEnd >= 0) {
    result.push({ beat: 0, measureNumber: 0, isPickupStart: true });
  }

  const firstMeasureIndex = clampedStart <= pickup ? 0 : Math.ceil((clampedStart - pickup) / bpm);
  for (let idx = firstMeasureIndex; ; idx++) {
    const beat = pickup + idx * bpm;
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
    texts[i] = syl.hyphen_next ? `${syl.text}-` : syl.text;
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
    phraseLabels[i] = phrase.section_name?.trim() || (PHRASE_FALLBACK_LABELS[i] ?? `P${i + 1}`);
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
  private prepared: PreparedScore | null = null;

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
  private latestRms = 0;
  private latestZone = TRACE_BREAK_ZONE;
  private latestFrameTimeSec = -1;
  private latestRmsTimeSec = -1;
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
  private visualRms = 0;
  private chevronShown = false;
  private lastVerseEndBeat = Number.POSITIVE_INFINITY;

  // Pre-allocated zero-GC celebration mote pool (in-pocket sparkles & golden phrase bursts)
  private static readonly MOTE_CAPACITY = 48;
  private readonly moteBeat = new Float64Array(PitchRollRenderer.MOTE_CAPACITY);
  private readonly moteMidi = new Float32Array(PitchRollRenderer.MOTE_CAPACITY);
  private readonly moteOffsetX = new Float32Array(PitchRollRenderer.MOTE_CAPACITY);
  private readonly moteOffsetY = new Float32Array(PitchRollRenderer.MOTE_CAPACITY);
  private readonly moteAge = new Float32Array(PitchRollRenderer.MOTE_CAPACITY).fill(-1);
  private readonly moteSize = new Float32Array(PitchRollRenderer.MOTE_CAPACITY);
  private readonly moteWarm = new Uint8Array(PitchRollRenderer.MOTE_CAPACITY);
  private moteHead = 0;
  private lastMoteEmitBeat = Number.NEGATIVE_INFINITY;
  private lastRenderTimeSec = 0;
  private lastInPocketStreakSec = 0;
  private lastReducedMotion = false;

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
  private lastRenderedBeat = 0;

  // Render-on-demand: skip redraws when nothing visible changed (idle stage costs ~0 CPU).
  private dirty = true;
  private baseAnimating = false;
  private liveDirty = false;
  private liveAnimating = false;
  private readonly lastSig: unknown[] = [];
  // Optional narrow canvas centred on the Now line holding the live pitch orb + meter, so a voice
  // heard while paused repaints ~80px instead of the whole stage.
  private overlayCanvas: CanvasElementLike | null = null;
  private overlayCtx: Canvas2DContextLike | null = null;
  private geoStageTop = TOP_MARKER_BAND;
  private geoStageBottom = 450;

  // Layered mode (setStrip): the score timeline is drawn into a wide strip canvas only when its
  // content changes (re-anchor, active note/syllable, zoom, theme) and scrolled by a compositor
  // animation in between; trace, hits, motes and fixed labels on the main canvas; Now line + orb on
  // the overlay. Each repaints only while it changes.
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
  private lastHitBeat = Number.NEGATIVE_INFINITY;
  /** Beat of the newest voiced trace point (silent frames add no visible ink). */
  private lastVoicedBeat = Number.NEGATIVE_INFINITY;
  private overlayBeat = Number.NaN;
  private marker: HTMLElement | null = null;

  /** Optional independent layer. The single-canvas path remains available to embedders. */
  setMarker(element: HTMLElement | null) {
    if (this.marker) this.marker.hidden = true;
    this.marker = element;
    if (element) element.hidden = true;
    this.liveDirty = true;
  }
  private readonly fixedSig: unknown[] = [];

  // Pre-allocated width caches for zero-GC pure note-name label rendering
  private readonly noteLabelWidths = new Float32Array(128);
  private readonly measureLabelWidths = new Float32Array(512);

  constructor(canvas: CanvasElementLike, options: PitchRollRendererOptions = {}) {
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("PitchRollRenderer requires a 2D canvas context.");
    }
    this.canvas = canvas;
    this.ctx = ctx;
    this.onSeek = options.onSeek;
    this.onScrubStateChange = options.onScrubStateChange;
    try {
      if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
        this.lastReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      }
    } catch {
      // Ignore matchMedia failures in non-DOM test environments.
    }
  }

  /** True while a redraw is pending or an animation is in flight (callers keep the frame loop hot). */
  wantsFrame(): boolean {
    return (
      this.dirty || this.liveDirty || this.inkDirty || this.baseAnimating || this.liveAnimating
    );
  }

  /** Attach the narrow Now-line overlay canvas (or null to draw the live orb on the stage). */
  setOverlay(canvas: CanvasElementLike | null): void {
    this.overlayCanvas = canvas;
    this.overlayCtx = canvas?.getContext("2d") ?? null;
    this.sizeOverlay();
    this.dirty = true;
  }

  /**
   * Layered mode (needs the overlay): `strip` = wide scrolling score canvas; the main canvas then
   * holds trace, hit fills, motes and the fixed labels (each extra canvas layer costs main-thread
   * commit time on every frame, so labels and ink share one); the overlay the Now line and orb.
   */
  setStrip(strip: StripElementLike | null): void {
    this.strip = strip;
    this.stripCtx = strip?.getContext("2d") ?? null;
    this.sizeStrip();
    this.dirty = true;
  }

  private sizeOverlay(): void {
    if (!this.overlayCanvas) return;
    this.overlayCanvas.width = Math.round(OVERLAY_HALF_WIDTH * 2 * this.dpr);
    this.overlayCanvas.height = Math.round(this.height * this.dpr);
  }

  private sizeStrip(): void {
    if (!this.strip) return;
    // ponytail: ~1/3 screen (120-320 px) of scroll room. Note/syllable changes redraw the strip a few
    // times a second anyway, and every committed frame costs more the wider the strip layer is.
    this.stripW = this.width + Math.max(120, Math.min(320, Math.round(this.width / 3)));
    this.strip.width = Math.round(this.stripW * this.dpr);
    this.strip.height = Math.round(this.height * this.dpr);
    this.strip.style.width = `${this.stripW}px`;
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
        this.sigSet(12, state.canvasTheme) |
        this.sigSet(13, state.livePitchZone === "in-pocket") |
        this.sigSet(14, state.micActive) |
        this.sigSet(15, state.reducedMotion)) !==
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

  private hasLiveMotes(): boolean {
    for (let m = 0; m < PitchRollRenderer.MOTE_CAPACITY; m++) {
      if ((this.moteAge[m] ?? -1) >= 0) return true;
    }
    return false;
  }

  /**
   * Layered frame: redraw the strip only when its content changes, otherwise just move it (compositor
   * animation); redraw the ink layer only while ink is visible and moving, the orb only while live.
   */
  private renderLayered(
    state: PitchRollRenderState,
    sctx: Canvas2DContextLike,
    octx: Canvas2DContextLike,
    nowTimeSec: number,
    dt: number,
    reducedMotion: boolean,
  ): void {
    const beat = this.isDragging ? this.scrubPreviewBeat : state.currentBeat;
    this.lastRenderedBeat = beat;
    this.activeBeat = beat;
    this.lastMyPart = state.myPart;
    this.lastInPocketStreakSec = state.inPocketStreakSec ?? 0;
    const pxPerBeat = computePixelsPerBeat(this.width);

    const prevMin = this.currentMinMidi;
    const prevMax = this.currentMaxMidi;
    if (this.prepared) {
      this.updateVerticalZoom(this.prepared, state.myPart, state.zoomMode, state.isPlaying);
    }
    const zoomMoved = prevMin !== this.currentMinMidi || prevMax !== this.currentMaxMidi;
    const labelsInStrip = !state.isPlaying && !this.isDragging;
    const sigChanged =
      (Number(this.syncSignature(state, true)) |
        this.sigSet(16, this.noteStateKey(state.myPart, beat)) |
        this.sigSet(17, this.syllableStateKey(state.activeVerseNumber, beat)) |
        this.sigSet(18, labelsInStrip)) !==
      0;
    const margin = this.stripW - this.width;
    let shift = (beat - this.stripAnchor) * pxPerBeat;
    const drawStrip =
      this.dirty ||
      sigChanged ||
      zoomMoved ||
      !(shift >= 0 && shift <= margin) ||
      (labelsInStrip && shift !== 0);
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
      if (labelsInStrip) {
        this.fixedLabels(state);
        sctx.save();
        sctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
        this.drawFixed(sctx, state.canvasTheme ?? LIGHT_STAGE_CANVAS_THEME);
        sctx.restore();
      }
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

    const live = this.liveDirty || this.liveAnimating;
    const leftBeat = displayBeat - (this.width * NOW_LINE_RATIO) / pxPerBeat;
    const motes = !reducedMotion && this.hasLiveMotes();
    const inkVisible =
      // + gap: the break dot after the last voiced point
      this.lastVoicedBeat + MAX_TRACE_GAP_BEATS >= leftBeat - 0.5 ||
      this.lastHitBeat >= leftBeat ||
      motes;
    // Paused and not scrubbing, the labels live in the (static) strip and an inkless main layer is
    // hidden: one canvas layer fewer on every committed frame (e.g. a voice heard while paused).
    const mainVisible = !labelsInStrip || inkVisible || this.inkShown;
    const main = (this.canvas as { style?: { visibility: string } }).style;
    if (main && main.visibility !== (mainVisible ? "" : "hidden")) {
      main.visibility = mainVisible ? "" : "hidden";
      this.inkDirty = true;
    }
    if (
      fixed > 0 ||
      motes ||
      this.inkDirty ||
      ((inkVisible || this.inkShown) && displayBeat !== this.overlayBeat)
    ) {
      this.inkDirty = false;
      this.inkShown = inkVisible;
      this.overlayBeat = displayBeat;
      this.renderInk(
        this.ctx,
        state,
        displayBeat,
        dt,
        reducedMotion,
        true,
        !labelsInStrip,
        fixed === 0 && !drawStrip && !this.isDragging,
      );
    }
    if (fixed === 2 || live) {
      this.liveDirty = false;
      this.renderOverlay(octx, state, nowTimeSec, dt, reducedMotion);
    }
    this.baseAnimating = state.isPlaying || (!reducedMotion && this.hasLiveMotes());
    this.liveAnimating = this.hasLiveMotion(nowTimeSec);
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
    const strip = this.strip;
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
   * Updates the fixed labels (left-edge note pills, count-in, phrase caption): 2 = layer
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
      state.countInBeatsRemaining > 0
        ? Math.max(1, Math.min(COUNT_IN_LABELS.length - 1, Math.ceil(state.countInBeatsRemaining)))
        : 0;
  }

  private drawFixed(ctx: Canvas2DContextLike, theme: StageCanvasTheme): void {
    const countIn = this.fixedCountIn;
    const caption = this.fixedCaption;
    if (this.prepared) {
      const stageTop = this.geoStageTop;
      const stageBottom = this.geoStageBottom;
      this.renderNotePills(
        ctx,
        theme,
        stageTop,
        stageBottom,
        this.currentMinMidi,
        this.currentMaxMidi,
      );
      if (countIn > 0) {
        ctx.fillStyle = theme.brass;
        ctx.font = "600 13px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(
          COUNT_IN_LABELS[countIn] ?? "Breathe · 1",
          this.width * NOW_LINE_RATIO,
          stageTop + 14,
        );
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

  /** Hit fills, vocal ink and motes; `layer` = own canvas (clear first), `labels` = add fixed labels. */
  private renderInk(
    octx: Canvas2DContextLike,
    state: PitchRollRenderState,
    beat: number,
    dt: number,
    reducedMotion: boolean,
    layer: boolean,
    labels: boolean,
    partial = false,
  ): void {
    const ow = this.width;
    octx.save();
    octx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    // Only the wake moves. Keep the rest of the backing store intact except
    // when fixed text, geometry or the score changes.
    if (layer) {
      const dirtyWidth = this.width * NOW_LINE_RATIO + OVERLAY_HALF_WIDTH;
      if (partial) {
        octx.beginPath();
        octx.rect(0, 0, dirtyWidth, this.height);
        octx.clip();
      }
      octx.clearRect(0, 0, partial ? dirtyWidth : ow, this.height);
    }
    const prepared = this.prepared;
    if (prepared) {
      const theme = state.canvasTheme ?? LIGHT_STAGE_CANVAS_THEME;
      const scheme = state.palette ?? DEFAULT_PART_PALETTE;
      const stageTop = this.geoStageTop;
      const stageBottom = this.geoStageBottom;
      const stageHeight = Math.max(40, stageBottom - stageTop);
      const minMidi = this.currentMinMidi;
      const maxMidi = this.currentMaxMidi;
      const nowX = this.width * NOW_LINE_RATIO;
      const pxPerBeat = computePixelsPerBeat(this.width);
      const leftBeat = beat - nowX / pxPerBeat;
      const streak = state.inPocketStreakSec ?? 0;
      octx.save();
      octx.beginPath();
      octx.rect(0, stageTop, ow, stageHeight);
      octx.clip();
      if (this.lastHitBeat >= leftBeat) {
        this.renderMyPart(
          octx,
          getPartNotes(prepared.score, state.myPart),
          prepared.partNoteHitEndBeats[state.myPart],
          state.myPart,
          scheme,
          theme,
          beat,
          nowX,
          pxPerBeat,
          leftBeat,
          beat + 0.1,
          stageTop,
          stageBottom,
          minMidi,
          maxMidi,
          stageHeight / Math.max(1, maxMidi - minMidi),
          state.livePitchZone ?? null,
          0,
          this.lastVerseEndBeat,
          true,
          true,
        );
      }
      this.renderVocalTrace(
        octx,
        scheme,
        theme,
        state.myPart,
        beat,
        nowX,
        pxPerBeat,
        leftBeat,
        stageTop,
        stageBottom,
        minMidi,
        maxMidi,
        dt,
        streak,
        reducedMotion,
      );
      octx.restore();
      if (labels) this.drawFixed(octx, theme);
    }
    octx.restore();
  }

  private strokeNowLine(ctx: Canvas2DContextLike, theme: StageCanvasTheme, x: number): void {
    ctx.strokeStyle = theme.nowLine;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x, this.geoStageTop);
    ctx.lineTo(x, this.geoStageBottom);
    ctx.stroke();
  }

  setScore(score: SongScore | null): void {
    this.dirty = true;
    this.prepared = score ? prepareScore(score) : null;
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

    if (this.lastReducedMotion) return;
    const centerMidi = (this.currentMinMidi + this.currentMaxMidi) * 0.5;
    const centerBeat = this.lastRenderedBeat;
    for (let k = 0; k < GOLD_BURST_OFFSET_X.length; k++) {
      const mIdx = this.moteHead;
      this.moteBeat[mIdx] = centerBeat;
      this.moteMidi[mIdx] = centerMidi;
      this.moteOffsetX[mIdx] = GOLD_BURST_OFFSET_X[k] ?? 0;
      this.moteOffsetY[mIdx] = GOLD_BURST_OFFSET_Y[k] ?? 0;
      this.moteAge[mIdx] = 0;
      this.moteSize[mIdx] = GOLD_BURST_SIZES[k] ?? 3.6;
      this.moteWarm[mIdx] = 3;
      this.moteHead = (mIdx + 1) % PitchRollRenderer.MOTE_CAPACITY;
    }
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
    this.sizeOverlay();
    this.sizeStrip();
  }

  clearHits(): void {
    this.dirty = true;
    this.inkDirty = true;
    this.lastHitBeat = Number.NEGATIVE_INFINITY;
    if (!this.prepared) return;
    for (let p = 0; p < PART_NAMES.length; p++) {
      const part = PART_NAMES[p];
      if (part) {
        this.prepared.partNoteHitEndBeats[part].fill(-1);
      }
    }
  }

  resetMarker(): void {
    if (this.marker) this.marker.hidden = true;
    this.dirty = true;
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
    this.visualRms = 0;
    this.chevronShown = false;
  }

  /** Clears ink trail and per-note hit progress without blinking the live pitch marker or RMS meter. */
  clearInkAndHits(): void {
    this.traceHead = 0;
    this.traceCount = 0;
    this.lastPushedBeat = Number.NEGATIVE_INFINITY;
    this.lastVoicedBeat = Number.NEGATIVE_INFINITY;
    this.lastMoteEmitBeat = Number.NEGATIVE_INFINITY;
    this.lastInPocketStreakSec = 0;
    this.moteOffsetX.fill(0);
    this.moteAge.fill(-1);
    this.clearHits();
  }

  /**
   * Preserves trailing vocal ink, motes, and smooth marker state across a natural strophic verse wrap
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
    if (Number.isFinite(this.lastMoteEmitBeat)) {
      this.lastMoteEmitBeat -= prevVerseEndBeat;
    }
    for (let m = 0; m < PitchRollRenderer.MOTE_CAPACITY; m++) {
      if ((this.moteAge[m] ?? -1) >= 0) {
        this.moteBeat[m] = (this.moteBeat[m] ?? 0) - prevVerseEndBeat;
      }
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
    this.latestRms = Number.isFinite(frame.rms) ? frame.rms : 0;
    this.latestRmsTimeSec = wallSec;
    // Silent, pitchless frames while paused change nothing on screen once the meter has settled.
    // Playing frames add trace ink / hit fill, so the whole stage repaints.
    if (isPlaying) {
      if (!this.stripCtx) this.dirty = true;
      else if (frame.midiFloat !== null) this.inkDirty = true;
    }
    if (this.latestRms > RMS_VISIBLE || this.visualRms > RMS_VISIBLE || frame.midiFloat !== null) {
      this.liveDirty = true;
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

    if (
      frame.zone === "in-pocket" &&
      !frame.isOnsetGrace &&
      Number.isFinite(displayMidi) &&
      frame.beat - this.lastMoteEmitBeat >= 0.14
    ) {
      const mIdx = this.moteHead;
      const streak = this.lastInPocketStreakSec;
      const streakScale = 1 + Math.min(0.32, Math.max(0, (streak - 1) * 0.08));
      this.moteBeat[mIdx] = frame.beat;
      this.moteMidi[mIdx] = displayMidi;
      this.moteOffsetX[mIdx] = 0;
      this.moteOffsetY[mIdx] = ((mIdx % 7) - 3) * 1.1;
      this.moteAge[mIdx] = 0;
      this.moteSize[mIdx] = (2.2 + (mIdx % 3) * 0.75) * streakScale;
      this.moteWarm[mIdx] = streak >= 4 ? 2 : streak >= 2 && mIdx % 3 === 0 ? 2 : mIdx % 2;
      this.moteHead = (mIdx + 1) % PitchRollRenderer.MOTE_CAPACITY;
      this.lastMoteEmitBeat = frame.beat;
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

  render(state: PitchRollRenderState): void {
    const nowTimeSec = state.nowTimeSec ?? 0;
    const dt =
      this.lastRenderTimeSec > 0 && nowTimeSec > this.lastRenderTimeSec
        ? Math.min(0.05, nowTimeSec - this.lastRenderTimeSec)
        : 0.016;
    // Keep the wall clock fresh even on skipped frames: pushPitchFrame() falls back to it.
    if (nowTimeSec > 0) {
      this.lastRenderTimeSec = nowTimeSec;
    }
    const reducedMotion = state.reducedMotion ?? this.lastReducedMotion;
    this.lastReducedMotion = reducedMotion;
    const overlay = this.overlayCtx;
    if (this.stripCtx && overlay) {
      this.renderLayered(state, this.stripCtx, overlay, nowTimeSec, dt, reducedMotion);
      return;
    }
    const sigChanged = this.syncSignature(state);
    const live = this.liveDirty || this.liveAnimating;
    const drawBase = sigChanged || this.dirty || this.baseAnimating || (live && !overlay);
    this.inkDirty = false;
    if (!drawBase && !live) return;
    this.dirty = false;
    this.liveDirty = false;

    if (drawBase) {
      // Single canvas (no strip attached): every layer composed onto the main canvas.
      const beat = this.isDragging ? this.scrubPreviewBeat : state.currentBeat;
      const ctx = this.ctx;
      this.lastRenderedBeat = beat;
      this.activeBeat = beat;
      if (this.prepared) {
        this.updateVerticalZoom(this.prepared, state.myPart, state.zoomMode, state.isPlaying);
      }
      this.renderBase(ctx, this.width, beat, state);
      this.renderInk(ctx, state, beat, dt, reducedMotion, false, false);
      if (this.prepared) {
        const theme = state.canvasTheme ?? LIGHT_STAGE_CANVAS_THEME;
        const nowX = this.width * NOW_LINE_RATIO;
        ctx.save();
        ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
        this.strokeNowLine(ctx, theme, nowX);
        if (!overlay) {
          this.renderLivePitchIndicator(
            ctx,
            theme,
            nowX,
            this.geoStageTop,
            this.geoStageBottom,
            this.currentMinMidi,
            this.currentMaxMidi,
            nowTimeSec,
            dt,
            state.inPocketStreakSec ?? 0,
            Boolean(state.micActive),
            reducedMotion,
          );
        }
        this.syncFixed(state);
        this.drawFixed(ctx, theme);
        ctx.restore();
      }
    }
    if (overlay) this.renderOverlay(overlay, state, nowTimeSec, dt, reducedMotion);

    this.baseAnimating = state.isPlaying || (!reducedMotion && this.hasLiveMotes());
    this.liveAnimating = this.hasLiveMotion(nowTimeSec);
  }

  /** Live pitch orb, tether, chevrons and RMS meter on the narrow Now-line overlay canvas. */
  private renderOverlay(
    octx: Canvas2DContextLike,
    state: PitchRollRenderState,
    nowTimeSec: number,
    dt: number,
    reducedMotion: boolean,
  ): void {
    const dpr = this.dpr;
    const theme = state.canvasTheme ?? LIGHT_STAGE_CANVAS_THEME;
    octx.save();
    octx.setTransform(dpr, 0, 0, dpr, 0, 0);
    octx.clearRect(0, 0, OVERLAY_HALF_WIDTH * 2, this.height);
    if (this.prepared) {
      // Layered mode: the Now line sits above the ink and under the orb, as on the single canvas.
      if (this.stripCtx) this.strokeNowLine(octx, theme, OVERLAY_HALF_WIDTH);
      this.renderLivePitchIndicator(
        octx,
        theme,
        OVERLAY_HALF_WIDTH,
        this.geoStageTop,
        this.geoStageBottom,
        this.currentMinMidi,
        this.currentMaxMidi,
        nowTimeSec,
        dt,
        state.inPocketStreakSec ?? 0,
        Boolean(state.micActive),
        reducedMotion,
      );
    }
    octx.restore();
  }

  /**
   * Draws the score timeline into `ctx` (`width` CSS px wide, positions relative to `beat`; active
   * and lead-in state from `this.activeBeat`). Trace, hits, Now line, orb, left-edge pills and the
   * count-in are separate passes (renderInk / renderOverlay / drawFixed) so they can live on their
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
    // Paused: hold the current-note halo still so a live voice only repaints the Now-line overlay.
    this.lastInPocketStreakSec = state.inPocketStreakSec ?? 0;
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
    if (showPrevWrap) {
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
        verseEndBeat,
        nextVerseEndBeat,
      );
    }

    // 6. My Part prominent ±40¢ rounded note ribbons + Yousician hit-fill + living note aura
    const myPartNotes = getPartNotes(score, state.myPart);
    const myHitEnds = prepared.partNoteHitEndBeats[state.myPart];
    if (showPrevWrap) {
      this.renderMyPart(
        ctx,
        myPartNotes,
        myHitEnds,
        state.myPart,
        scheme,
        theme,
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
        null,
        -prevVerseEndBeat,
        prevVerseEndBeat,
        false,
      );
    }
    this.renderMyPart(
      ctx,
      myPartNotes,
      myHitEnds,
      state.myPart,
      scheme,
      theme,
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
      state.livePitchZone ?? null,
      0,
      verseEndBeat,
      true,
    );
    if (showNextWrap) {
      this.renderMyPart(
        ctx,
        myPartNotes,
        myHitEnds,
        state.myPart,
        scheme,
        theme,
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
        null,
        verseEndBeat,
        nextVerseEndBeat,
        false,
      );
    }

    // 7b. Bar-number labels above note borders (left-edge note pills: renderFixed)
    this.renderStageLabelPills(ctx, theme, stageTop);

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

  /** Live orb still gliding/fading or RMS meter still moving. */
  private hasLiveMotion(nowTimeSec: number): boolean {
    if (Number.isFinite(this.visualDisplayMidi) || this.visualRms > RMS_VISIBLE) return true;
    return (
      this.latestRms > RMS_VISIBLE &&
      this.latestRmsTimeSec >= 0 &&
      Math.abs(nowTimeSec - this.latestRmsTimeSec) <= 0.6
    );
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
    const bpm = Math.max(1, score.beats_per_measure);
    const pickup = Math.max(0, score.pickup_beats);
    const minBeat = Math.max(0, leftBeat - beatOffset);
    const maxBeat = Math.min(cycleMaxBeat, rightBeat - beatOffset);
    if (maxBeat < minBeat - 1e-6) return;

    // Subtle beat ticks
    ctx.strokeStyle = theme.beatTick;
    ctx.lineWidth = 1;
    const firstTick = Math.ceil(minBeat);
    const tickLimit = skipEndBoundary ? maxBeat - 1e-4 : maxBeat + 1e-6;
    for (let tb = firstTick; tb <= tickLimit; tb += 1) {
      const x = nowX + (tb + beatOffset - beat) * pxPerBeat;
      ctx.beginPath();
      ctx.moveTo(x, stageTop);
      ctx.lineTo(x, stageBottom);
      ctx.stroke();
    }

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
    const firstIdx = minBeat <= pickup ? 0 : Math.ceil((minBeat - pickup) / bpm);
    const barLimit = skipEndBoundary ? cycleMaxBeat - 1e-4 : maxBeat + 1e-6;
    for (let idx = firstIdx; ; idx++) {
      const mb = pickup + idx * bpm;
      if (mb > maxBeat + 1e-6 || mb > barLimit) break;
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

  private renderStageLabelPills(
    ctx: Canvas2DContextLike,
    theme: StageCanvasTheme,
    stageTop: number,
  ): void {
    ctx.font = "500 10px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";

    // Bar-number labels with subtle frosted pill halo
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    for (let i = 0; i < this.visibleBarCount; i++) {
      const measureNumber = this.visibleBarNums[i] ?? 0;
      const label = MEASURE_LABELS[measureNumber] ?? "";
      if (!label) continue;
      let textW = this.measureLabelWidths[measureNumber] ?? 0;
      if (textW <= 0) {
        textW = ctx.measureText(label).width;
        this.measureLabelWidths[measureNumber] = textW;
      }
      const x = this.visibleBarX[i] ?? 0;
      drawRoundedBar(ctx, x + 2, stageTop + 2, textW + 8, 13, 4);
      ctx.fillStyle = theme.labelHaloFill;
      ctx.fill();
      ctx.strokeStyle = theme.labelHaloBorder;
      ctx.lineWidth = 0.75;
      ctx.stroke();
      ctx.fillStyle = theme.inkMuted;
      ctx.fillText(label, x + 6, stageTop + 8.5);
    }
  }

  /** Left-edge pure note-name pills on tonic & fifth anchor lines (zero solfège). */
  private renderNotePills(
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

      let textW = this.noteLabelWidths[midi] ?? 0;
      if (textW <= 0) {
        textW = ctx.measureText(label).width;
        this.noteLabelWidths[midi] = textW;
      }

      drawRoundedBar(ctx, 4, labelY - 6.5, textW + 8, 13, 4);
      ctx.fillStyle = theme.labelHaloFill;
      ctx.fill();
      ctx.strokeStyle = theme.labelHaloBorder;
      ctx.lineWidth = 0.75;
      ctx.stroke();

      ctx.fillStyle = role === 1 ? theme.slate : theme.brass;
      ctx.fillText(label, 8, labelY);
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
      ctx.fillText(labels[i] ?? "", x + 5, TOP_MARKER_BAND * 0.5);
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

  private renderMyPart(
    ctx: Canvas2DContextLike,
    notes: readonly NoteEvent[],
    hitEndBeats: Float32Array,
    myPart: PartName,
    scheme: PartPaletteScheme,
    theme: StageCanvasTheme,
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
    livePitchZone: PitchFrame["zone"] | null,
    beatOffset: number,
    cycleMaxBeat: number,
    allowActiveAndHits: boolean,
    hitsPass = false,
  ): void {
    const activeBeat = this.activeBeat;
    // Vertical height physically represents the ±40¢ (0.8 semitone) in-tune pocket
    const pocketHeight = Math.max(12, pxPerSemitone * ((CHORAL_POCKET_CENTS * 2) / 100));
    const halfPocket = pocketHeight * 0.5;
    const radius = Math.min(8, halfPocket * 0.7);
    const colors = getPartColors(myPart, scheme);
    const goldFill = theme.isDark ? GOLD_FILL_DARK : GOLD_FILL_LIGHT;
    const goldStroke = theme.isDark ? GOLD_STROKE_DARK : GOLD_STROKE_LIGHT;
    const inPocketNow = livePitchZone === "in-pocket";
    // ponytail: halo held still (a breathing halo would force a strip redraw every frame); upgrade
    // path = a CSS-animated halo element on the strip.
    const pulse = 0.45;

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
      const gap = note.articulated ? 1.5 : 0;
      const w = Math.max(4, dur * pxPerBeat - gap);
      const cy = this.midiToScreenY(note.midi, stageTop, stageBottom, minMidi, maxMidi);
      const isCurrent =
        allowActiveAndHits && activeBeat >= shiftedStart && activeBeat <= shiftedEnd;
      // Subtle lead-in anticipation glow on upcoming target note (~200ms before entrance) so
      // singer's eye & breath prepare naturally without ever faking the live pitch orb.
      const beatsUntilStart = shiftedStart - activeBeat;
      const inLeadIn =
        !isCurrent && allowActiveAndHits && beatsUntilStart > 0 && beatsUntilStart <= LEAD_IN_BEATS;
      // ponytail: lead-in glow at mid strength (one strip redraw per note instead of every frame of
      // the 0.35-beat ramp).
      const leadInRatio = inLeadIn ? 0.5 : 0;
      const isGolden =
        allowActiveAndHits &&
        note.phrase_index >= 0 &&
        note.phrase_index < this.goldenPhrases.length &&
        this.goldenPhrases[note.phrase_index] === 1;

      if (hitsPass) {
        // Ink layer: Yousician-style progressive fill for the sung in-pocket portion (gilded gold
        // for Golden Phrases), then the outline re-stroked on top as on the strip.
        const hitEnd = hitEndBeats[i] ?? -1;
        if (!(hitEnd > note.start_beat + 0.01)) continue;
        const ratio = Math.max(0, Math.min(1, (hitEnd - note.start_beat) / Math.max(0.05, dur)));
        ctx.save();
        drawRoundedBar(ctx, x, cy - halfPocket, w, pocketHeight, radius);
        ctx.clip();
        ctx.globalAlpha = isGolden ? (theme.isDark ? 0.54 : 0.44) : theme.isDark ? 0.42 : 0.34;
        ctx.fillStyle = isGolden ? goldFill : theme.sage;
        ctx.fillRect(x, cy - halfPocket, Math.max(4, w * ratio), pocketHeight);
        ctx.restore();
      } else if (isCurrent) {
        // Soft fuzzy glow halo on currently sounding note ribbon, lead-in note, or Golden Phrase
        const pad = 4 + (inPocketNow ? 2.5 * pulse : 1.2 * pulse);
        drawRoundedBar(
          ctx,
          x - pad * 0.6,
          cy - halfPocket - pad,
          w + pad * 1.2,
          pocketHeight + pad * 2,
          radius + pad,
        );
        ctx.globalAlpha = inPocketNow ? 0.28 : 0.16;
        ctx.fillStyle = inPocketNow ? theme.sage : colors.main;
        ctx.fill();
        ctx.globalAlpha = 1;
      } else if (leadInRatio > 0) {
        const lPad = 1.5 + leadInRatio * 2.4;
        drawRoundedBar(
          ctx,
          x - lPad * 0.5,
          cy - halfPocket - lPad,
          w + lPad,
          pocketHeight + lPad * 2,
          radius + lPad,
        );
        ctx.globalAlpha = 0.06 + leadInRatio * 0.1;
        ctx.fillStyle = colors.main;
        ctx.fill();
        ctx.globalAlpha = 1;
      } else if (isGolden) {
        const gPad = 2.5;
        drawRoundedBar(
          ctx,
          x - gPad * 0.5,
          cy - halfPocket - gPad,
          w + gPad,
          pocketHeight + gPad * 2,
          radius + gPad,
        );
        ctx.globalAlpha = theme.isDark ? 0.22 : 0.16;
        ctx.fillStyle = goldFill;
        ctx.fill();
        ctx.globalAlpha = 1;
      }

      if (!hitsPass) {
        drawRoundedBar(ctx, x, cy - halfPocket, w, pocketHeight, radius);
        ctx.fillStyle = isCurrent ? colors.ribbonActiveFill : colors.ribbonFill;
        ctx.fill();
      }

      const accent = isGolden
        ? goldStroke
        : isCurrent
          ? inPocketNow
            ? theme.sage
            : theme.brass
          : null;
      drawRoundedBar(ctx, x, cy - halfPocket, w, pocketHeight, radius);
      ctx.strokeStyle = accent ?? colors.ribbonStroke;
      ctx.lineWidth = isCurrent ? (inPocketNow ? 2.1 : 1.85) : isGolden ? 1.75 : 1.25;
      ctx.stroke();

      // Exact target pitch center line inside the ±40¢ pocket
      ctx.strokeStyle = accent ?? colors.ribbonCenter;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(x + 2, cy);
      ctx.lineTo(x + w - 2, cy);
      ctx.stroke();

      // Crisp onset tick for articulated fresh attacks (distinguishes repeated same-pitch notes)
      if (note.articulated) {
        ctx.strokeStyle = theme.ink;
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(x + 1, cy - halfPocket + 2);
        ctx.lineTo(x + 1, cy + halfPocket - 2);
        ctx.stroke();
      }
    }
  }

  private renderVocalTrace(
    ctx: Canvas2DContextLike,
    scheme: PartPaletteScheme,
    theme: StageCanvasTheme,
    myPart: PartName,
    beat: number,
    nowX: number,
    pxPerBeat: number,
    leftBeat: number,
    stageTop: number,
    stageBottom: number,
    minMidi: number,
    maxMidi: number,
    dt: number,
    inPocketStreakSec: number,
    reducedMotion: boolean,
  ): void {
    const partColor = getPartColors(myPart, scheme).main;
    const goldSoft = theme.isDark ? GOLD_FILL_DARK : GOLD_FILL_LIGHT;
    const goldBright = theme.isDark ? GOLD_STROKE_DARK : GOLD_FILL_LIGHT;
    const streakBoost = Math.min(0.22, Math.max(0, (inPocketStreakSec - 1.5) * 0.065));

    // Gentle celebration motes drifting behind sung in-pocket moments & Golden Phrases (zero allocation)
    if (!reducedMotion) {
      for (let m = 0; m < PitchRollRenderer.MOTE_CAPACITY; m++) {
        const age = this.moteAge[m] ?? -1;
        if (age < 0) continue;
        const warm = this.moteWarm[m] ?? 0;
        const maxAge = warm === 3 ? 1.15 : 0.95;
        const nextAge = age + dt;
        if (nextAge >= maxAge) {
          this.moteAge[m] = -1;
          continue;
        }
        this.moteAge[m] = nextAge;
        const mb = this.moteBeat[m] ?? 0;
        const mm = this.moteMidi[m] ?? 60;
        if (mb < leftBeat - 0.5 || mb > beat + 0.1) continue;
        const progress = nextAge / maxAge;
        const mx =
          nowX + (mb - beat) * pxPerBeat + (this.moteOffsetX[m] ?? 0) * (1 + progress * 0.9);
        const baseY = this.midiToScreenY(mm, stageTop, stageBottom, minMidi, maxMidi);
        const rise = warm === 3 ? 24 : 18;
        const my =
          baseY + (this.moteOffsetY[m] ?? 0) - progress * rise + Math.sin(progress * 6.2 + m) * 2.5;
        const mr =
          (this.moteSize[m] ?? 2.4) * (warm === 3 ? 1 : 1 + streakBoost) * (1 - progress * 0.45);
        ctx.globalAlpha = (warm === 3 ? 0.82 : warm === 2 ? 0.72 : 0.65) * (1 - progress);
        ctx.fillStyle =
          warm === 3 ? goldBright : warm === 2 ? goldSoft : warm === 1 ? theme.sage : partColor;
        ctx.beginPath();
        ctx.arc(mx, my, mr, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    const count = this.traceCount;
    if (count === 0) {
      ctx.globalAlpha = 1;
      return;
    }

    const startIdx = (this.traceHead - count + TRACE_CAPACITY) % TRACE_CAPACITY;
    let prevX = 0;
    let prevY = 0;
    let prevMidX = 0;
    let prevMidY = 0;
    let prevBeat = Number.NEGATIVE_INFINITY;
    let prevVoiced = false;
    let runLen = 0;

    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    for (let k = 0; k < count; k++) {
      const idx = (startIdx + k) % TRACE_CAPACITY;
      const tb = this.traceBeat[idx] ?? 0;
      if (tb < leftBeat - 0.5 || tb > beat + 0.08) {
        prevVoiced = false;
        runLen = 0;
        continue;
      }

      const zone = this.traceZone[idx] ?? TRACE_BREAK_ZONE;
      const midi = this.traceMidi[idx] ?? Number.NaN;
      const cents = this.traceCents[idx] ?? Number.NaN;
      const x = nowX + (tb - beat) * pxPerBeat;

      // Wake fades softly toward the left edge
      const wakeRatio = nowX > 1 ? Math.max(0.15, Math.min(1, x / nowX)) : 1;

      if (!Number.isFinite(midi)) {
        if (prevVoiced) {
          ctx.globalAlpha = 0.45 * wakeRatio;
          ctx.fillStyle = theme.neutralDot;
          ctx.beginPath();
          ctx.arc(x, prevY, 2.1, 0, Math.PI * 2);
          ctx.fill();
        }
        prevVoiced = false;
        runLen = 0;
        prevBeat = tb;
        continue;
      }

      const rawY = this.midiToScreenY(midi, stageTop, stageBottom, minMidi, maxMidi);
      const y = Math.max(stageTop + 10, Math.min(stageBottom - 10, rawY));
      // Coalesce subpixel samples only within a continuous, nearly flat run.
      // Always retain the latest endpoint, turns, zone changes and breath gaps.
      if (
        prevVoiced &&
        k + 1 < count &&
        x >= prevX &&
        x - prevX < 1.25 &&
        Math.abs(y - prevY) < 0.45 &&
        zone === this.traceZone[(idx + TRACE_CAPACITY - 1) % TRACE_CAPACITY] &&
        Number.isFinite(this.traceMidi[(idx + 1) % TRACE_CAPACITY])
      )
        continue;
      const color = centsToGradientColor(cents, zone === TRACE_BREAK_ZONE, theme.isDark);

      if (prevVoiced && tb > prevBeat && tb - prevBeat <= MAX_TRACE_GAP_BEATS) {
        const midX = (prevX + x) * 0.5;
        const midY = (prevY + y) * 0.5;
        const useCurve = runLen >= 2;
        if (zone === 0 && wakeRatio > 0.35) {
          ctx.globalAlpha = 0.24 * wakeRatio;
          ctx.strokeStyle = color;
          ctx.lineWidth = 10;
          ctx.beginPath();
          if (useCurve) {
            ctx.moveTo(prevMidX, prevMidY);
            ctx.quadraticCurveTo(prevX, prevY, midX, midY);
          } else {
            ctx.moveTo(prevX, prevY);
            ctx.lineTo(midX, midY);
          }
          ctx.stroke();
        }
        ctx.globalAlpha = (zone === TRACE_BREAK_ZONE ? 0.55 : 0.92) * wakeRatio;
        ctx.strokeStyle = color;
        ctx.lineWidth = 4.4;
        ctx.beginPath();
        if (useCurve) {
          ctx.moveTo(prevMidX, prevMidY);
          ctx.quadraticCurveTo(prevX, prevY, midX, midY);
        } else {
          ctx.moveTo(prevX, prevY);
          ctx.lineTo(midX, midY);
        }
        ctx.stroke();
        prevMidX = midX;
        prevMidY = midY;
        runLen += 1;
      } else {
        ctx.globalAlpha = (zone === TRACE_BREAK_ZONE ? 0.55 : 0.88) * wakeRatio;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(x, y, 2.5, 0, Math.PI * 2);
        ctx.fill();
        prevMidX = x;
        prevMidY = y;
        runLen = 1;
      }

      prevX = x;
      prevY = y;
      prevBeat = tb;
      prevVoiced = true;
    }

    ctx.globalAlpha = 1;
  }

  private renderLivePitchIndicator(
    ctx: Canvas2DContextLike,
    theme: StageCanvasTheme,
    nowX: number,
    stageTop: number,
    stageBottom: number,
    minMidi: number,
    maxMidi: number,
    nowTimeSec: number,
    dt: number,
    inPocketStreakSec: number,
    micActive: boolean,
    reducedMotion: boolean,
  ): void {
    // 1. Subtle smoothed voice input level meter at bottom of Now Line (confirms mic is hearing singer)
    const rmsFresh =
      this.latestRmsTimeSec >= 0 &&
      (nowTimeSec <= 0 || Math.abs(nowTimeSec - this.latestRmsTimeSec) <= 0.6);
    const targetRms = rmsFresh ? this.latestRms : 0;
    const rmsTau = targetRms > this.visualRms ? 0.04 : 0.16;
    const rmsAlpha = 1 - Math.exp(-Math.max(0.004, dt) / rmsTau);
    this.visualRms += (targetRms - this.visualRms) * rmsAlpha;
    if (this.visualRms < 0.0005) this.visualRms = 0;

    if (micActive || (rmsFresh && this.visualRms > 0.0015)) {
      const meterH = 40;
      const meterW = 5;
      const meterX = nowX - meterW * 0.5;
      const meterY = stageBottom - meterH - 6;
      const level =
        this.visualRms > 0.0015 ? Math.max(0, Math.min(1, (this.visualRms / 0.12) ** 0.65)) : 0;

      // Instant (~5ms) voicing pulse along the Now Line when RMS rises before YIN locks pitch.
      if (level > 0.14 && !reducedMotion) {
        const pulseAlpha = Math.min(0.24, (level - 0.14) * 0.28);
        ctx.strokeStyle =
          this.latestZone === 0 ? theme.sage : this.latestZone === 1 ? theme.amber : theme.nowLine;
        ctx.lineWidth = 6 + level * 4;
        ctx.globalAlpha = pulseAlpha;
        ctx.beginPath();
        ctx.moveTo(nowX, stageTop);
        ctx.lineTo(nowX, stageBottom);
        ctx.stroke();
      }

      drawRoundedBar(ctx, meterX, meterY, meterW, meterH, 2.5);
      ctx.fillStyle = theme.labelHaloBorder;
      ctx.globalAlpha = 0.72;
      ctx.fill();

      if (level > 0.03) {
        const fillH = Math.max(5, meterH * level);
        drawRoundedBar(ctx, meterX, meterY + (meterH - fillH), meterW, fillH, 2.5);
        ctx.fillStyle =
          this.latestZone === 0 ? theme.sage : this.latestZone === 1 ? theme.amber : theme.slate;
        ctx.globalAlpha = 0.94;
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }

    // 2. Stabilized live pitch orb, vertical target tether & directional chevron (zero tuning text)
    if (!Number.isFinite(this.latestDisplayMidi)) {
      if (this.marker) this.marker.hidden = true;
      this.visualDisplayMidi = Number.NaN;
      this.visualCents = Number.NaN;
      this.chevronShown = false;
      return;
    }
    const ageSec =
      this.latestFrameTimeSec >= 0 && nowTimeSec > 0
        ? Math.max(0, nowTimeSec - this.latestFrameTimeSec)
        : 0;
    if (ageSec > 0.55) {
      if (this.marker) this.marker.hidden = true;
      this.visualDisplayMidi = Number.NaN;
      this.visualCents = Number.NaN;
      this.chevronShown = false;
      return;
    }
    const fadeAlpha = ageSec <= 0.28 ? 1 : Math.max(0, 1 - (ageSec - 0.28) / 0.27);

    const hasTarget = Number.isFinite(this.latestTargetMidi) && Number.isFinite(this.latestCents);
    const isUncertain = this.latestZone === TRACE_BREAK_ZONE || this.latestIsBleedUncertain;

    // Honest 1:1 smoothed pitch: orb and ink always agree without magnetic target distortion.
    const targetVisualMidi = this.latestDisplayMidi;

    // Frame-rate-independent snappy 1-Euro glide: calm on steady holds (45ms), instant on steps (16ms).
    const safeDt = Math.max(0.004, dt);
    if (!Number.isFinite(this.visualDisplayMidi)) {
      this.visualDisplayMidi = targetVisualMidi;
    } else {
      const deltaMidi = targetVisualMidi - this.visualDisplayMidi;
      const absDelta = Math.abs(deltaMidi);
      // The median has already confirmed large steps. A second slow glide
      // would draw intermediate pitches that were never sung.
      const alpha =
        absDelta >= 0.85
          ? 1
          : 1 - Math.exp(-safeDt / (0.045 - 0.029 * Math.max(0, (absDelta - 0.3) / 0.55)));
      this.visualDisplayMidi += deltaMidi * alpha;
    }

    if (hasTarget && !isUncertain) {
      if (!Number.isFinite(this.visualCents)) {
        this.visualCents = this.latestCents;
      } else {
        const cAlpha = 1 - Math.exp(-safeDt / 0.055);
        this.visualCents += (this.latestCents - this.visualCents) * cAlpha;
      }
    } else {
      this.visualCents = Number.NaN;
    }

    const effectiveCents = Number.isFinite(this.visualCents) ? this.visualCents : this.latestCents;
    const absEffectiveCents = Number.isFinite(effectiveCents)
      ? Math.abs(effectiveCents)
      : Number.POSITIVE_INFINITY;
    if (absEffectiveCents > 38) {
      this.chevronShown = true;
    } else if (absEffectiveCents < 26) {
      this.chevronShown = false;
    }

    const rawY = this.midiToScreenY(
      this.visualDisplayMidi,
      stageTop,
      stageBottom,
      minMidi,
      maxMidi,
    );
    const minOrbY = stageTop + 14;
    const maxOrbY = stageBottom - 14;
    const clippedHigh = rawY < minOrbY;
    const clippedLow = rawY > maxOrbY;
    const orbY = Math.max(minOrbY, Math.min(maxOrbY, rawY));

    const color = centsToGradientColor(effectiveCents, isUncertain, theme.isDark);
    const isPocket = !isUncertain && absEffectiveCents <= CHORAL_POCKET_CENTS;

    // Vertical tether line linking singer's orb to exact target note center
    if (hasTarget && !isUncertain) {
      const targetRawY = this.midiToScreenY(
        this.latestTargetMidi,
        stageTop,
        stageBottom,
        minMidi,
        maxMidi,
      );
      const targetY = Math.max(minOrbY, Math.min(maxOrbY, targetRawY));
      const deltaY = targetY - orbY;

      if (Math.abs(deltaY) > 6) {
        ctx.strokeStyle = color;
        ctx.lineWidth = 2.4;
        ctx.globalAlpha = 0.78 * fadeAlpha;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(nowX, orbY);
        ctx.lineTo(nowX, targetY);
        ctx.stroke();
        ctx.setLineDash([]);

        // Target anchor dot on the target pitch line
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(nowX, targetY, 3.2, 0, Math.PI * 2);
        ctx.fill();

        // Crisp directional chevron with hysteresis pointing toward the target note
        if (this.chevronShown) {
          const dir = deltaY < 0 ? -1 : 1; // -1 = sing higher (up), +1 = sing lower (down)
          const arrowY = orbY + dir * 13;
          ctx.fillStyle = color;
          ctx.globalAlpha = 0.95 * fadeAlpha;
          ctx.beginPath();
          ctx.moveTo(nowX, arrowY + dir * 5);
          ctx.lineTo(nowX - 5, arrowY - dir * 2);
          ctx.lineTo(nowX + 5, arrowY - dir * 2);
          ctx.closePath();
          ctx.fill();
        }
        ctx.globalAlpha = 1;
      }
    }

    // Subtle off-range directional caret when voice is outside the visible pitch window
    if (clippedHigh || clippedLow) {
      const dir = clippedHigh ? -1 : 1;
      const tipY = orbY + dir * 13;
      ctx.fillStyle = color;
      ctx.globalAlpha = 0.9 * fadeAlpha;
      ctx.beginPath();
      ctx.moveTo(nowX, tipY + dir * 4);
      ctx.lineTo(nowX - 4.5, tipY - dir * 2);
      ctx.lineTo(nowX + 4.5, tipY - dir * 2);
      ctx.closePath();
      ctx.fill();
    }

    if (this.marker) {
      if (this.marker.hidden) this.marker.hidden = false;
      const style = this.marker.style;
      style.transform = `translate3d(0,${orbY}px,0)`;
      style.color = color;
      style.opacity = String(fadeAlpha);
      style.borderColor = theme.background;
      return;
    }

    // Concentric breathing acoustic halo around live orb
    const streakBoost = isPocket ? Math.min(1, inPocketStreakSec * 0.7) : 0;
    const breath = reducedMotion ? 0.35 : 0.5 + 0.5 * Math.sin(nowTimeSec * 4.2);

    ctx.globalAlpha = (isPocket ? 0.26 : 0.16) * fadeAlpha;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(nowX, orbY, 11 + breath * 4 + streakBoost * 5, 0, Math.PI * 2);
    ctx.fill();

    ctx.globalAlpha = (isPocket ? 0.15 : 0.09) * fadeAlpha;
    ctx.beginPath();
    ctx.arc(nowX, orbY, 17 + breath * 5 + streakBoost * 7, 0, Math.PI * 2);
    ctx.fill();

    // Solid live voice orb with high-contrast halo ring
    ctx.globalAlpha = fadeAlpha;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(nowX, orbY, 6.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = theme.background;
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.globalAlpha = 1;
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
