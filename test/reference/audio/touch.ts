import type { NoteEvent, PartName, SongScore } from "../../../src/shared/baml.js";
import { scoreUnitsPerBeat, type TimbreId } from "../../../src/shared/player-contracts.js";

/** What a player's hands add to a written note. */
export interface Touch {
  /** Gentler hammer layer. */
  soft: boolean;
  gain: number;
  /** Early (negative) or late against the beat. */
  onsetSec: number;
  /** Silence before the next note; negative overlaps it. */
  gapSec: number;
}

/** A singer's voice, or the printed notes that only the instrument plays. */
export type Line = PartName | "Instrument";

const CENTRE: Record<Line, number> = {
  Soprano: 69,
  Alto: 62,
  Tenor: 57,
  Bass: 48,
  Instrument: 57,
};

/** Hammer speed in m/s, and how long a pressed key takes to throw it (Goebl, Bresin & Galembo 2005). */
const hammerSpeed = (db: number) => 1.5 * 10 ** (db / 21.8);
const travelMs = (db: number) => 89.41 * hammerSpeed(db) ** -0.5959;

/** Repeatable noise, mean 0, deviation 1, never past 3.5: a verse is played the same way each time. */
function noise(beat: number, salt: number): number {
  let sum = -2;
  let h = Math.imul(Math.round(beat * 96) + 1, 0x9e3779b1) ^ Math.imul(salt + 1, 0x85ebca6b);
  for (let i = 0; i < 4; i++) {
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
    h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
    h ^= h >>> 15;
    sum += (h >>> 0) / 2 ** 32;
  }
  return sum * Math.sqrt(3);
}

/** Loudness in dB from the phrase, the bar and the register: phrases swell, downbeats lean. */
function shapeDb(score: SongScore, part: Line, midi: number, beat: number): number {
  const phrase = score.phrases.find((p) => beat >= p.start_beat - 1e-6 && beat < p.end_beat - 1e-6);
  const arch = phrase
    ? (2 * (beat - phrase.start_beat)) / (phrase.end_beat - phrase.start_beat) - 1
    : 0;
  const { beats_per_measure: bar, pickup_beats: pickup } = score;
  const free = Boolean(score.bar_starts?.length);
  const inBar = free
    ? beat - (score.bar_starts?.findLast((b) => b <= beat + 0.01) ?? 0)
    : beat - pickup - Math.floor((beat - pickup + 0.01) / bar) * bar;
  let accent = -0.5;
  if (inBar < 0.02) accent = 1.2;
  else if (free)
    accent = 0; // chant has no regular strong and weak beats
  else if (Math.abs(inBar - bar / 2) < 0.02) accent = 0.4;
  else if (inBar % scoreUnitsPerBeat(score) > 0.02) accent = -1.2;
  return 1.5 - 3.5 * arch * arch + accent + 0.25 * (midi - CENTRE[part]);
}

/** The melody sits above the bass, and the bass above the inner voices. */
const voicingDb = (part: Line, lead: PartName) =>
  part === lead ? 1.5 : part === "Bass" ? -3 : -4.5;

/** No noise here: the recordings to download are chosen with it before playing. */
export function playsSoft(
  score: SongScore,
  part: Line,
  midi: number,
  beat: number,
  lead: PartName,
): boolean {
  return hammerSpeed(shapeDb(score, part, midi, beat) + voicingDb(part, lead)) < 1.2;
}

export function touchNote(note: {
  score: SongScore;
  timbre: TimbreId;
  part: Line;
  lead: PartName;
  midi: number;
  beat: number;
  durationBeat: number;
  /** Position in the whole performance, so verses differ from each other. */
  performedBeat: number;
  /** The note this voice sings directly afterwards, if there is no rest. */
  next: NoteEvent | undefined;
  secPerBeat: number;
}): Touch {
  const { score, part, lead, midi, beat, performedBeat, next } = note;
  const organ = note.timbre === "organ";
  const voice = part.charCodeAt(0);
  const finger = noise(performedBeat, voice);
  const shape = shapeDb(score, part, midi, beat) + 0.8 * noise(performedBeat, voice + 1000);
  const hammer = shape + voicingDb(part, lead);

  // The hand drifts slowly and quickly at once; the chord drifts together.
  const drift =
    [1, 2, 4, 8].reduce((s, n) => s + noise(Math.floor((performedBeat + 1e-6) / n), n), 0) / 2;
  // Fingers land together, but a softer hammer needs longer to arrive.
  const late = organ
    ? 9 * finger
    : Math.min(30, travelMs(hammer) - travelMs(shape + voicingDb(lead, lead))) + 4 * finger;

  const written = note.durationBeat * note.secPerBeat;
  const end = beat + note.durationBeat;
  let gapSec = 0;
  if (next) {
    if (score.phrases.some((p) => Math.abs(p.end_beat - end) < 0.02)) {
      gapSec = Math.min(0.32, written * 0.3);
    } else if (next.midi === midi) {
      gapSec = Math.min(organ ? 0.11 : 0.08, written * 0.25);
    } else {
      gapSec = organ ? Math.min(0.045 + 0.015 * finger, written * 0.25) : -0.02;
    }
  }

  return {
    soft: playsSoft(score, part, midi, beat, lead),
    // The mixer already sets the balance between voices, so only the shape reaches the level.
    gain: organ ? 1 : 10 ** ((shape + (part === "Bass" && part !== lead ? 1 : 0)) / 20),
    onsetSec: (6 * drift + late) / 1000,
    gapSec,
  };
}
