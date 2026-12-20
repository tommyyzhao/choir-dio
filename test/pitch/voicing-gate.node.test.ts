import { expect, it } from "bun:test";
import type { AccompanimentReference } from "../../src/shared/player-contracts.js";
import { PitchFrameProcessor } from "../../src/web/pitch/yin.js";

const ref: AccompanimentReference = {
  activeMidis: [50],
  accompanimentGain: 0,
  myPartMidi: 50,
  phraseIndex: 0,
  msSinceNoteOnset: 400,
};
const shown = (p: PitchFrameProcessor, hz: number | null, i: number) =>
  p.process({
    detection: { hz, confidence: hz === null ? 0 : 0.9, rms: 0.05 },
    timestampSec: i * 0.0107,
    beat: i * 0.02,
    ref,
    usingLoopbackAec: false,
  }).midiFloat !== null;

it("hides isolated rumble hits and shows a held note from its 3rd consecutive hop", () => {
  const p = new PitchFrameProcessor();
  // Scattered low hits with gaps or > 1 semitone jumps (heater rumble): never shown.
  const rumble = [62, null, 88, 57, null, null, 95, 66, null, 71];
  expect(rumble.map((hz, i) => shown(p, hz, i)).some(Boolean)).toBe(false);
  // Sung D3 with vibrato-scale wobble: hidden for 2 hops, then shown.
  const sung = [147, 148, 146.5, 147.5, 147];
  expect(sung.map((hz, i) => shown(p, hz, 10 + i))).toEqual([false, false, true, true, true]);
});
