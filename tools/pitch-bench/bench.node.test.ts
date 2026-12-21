import { expect, test } from "bun:test";
import { referenceAt } from "./corpus";
import { counts, firstCorrect, latency, rates, scoreFrame } from "./metrics";
import { replay, visibility } from "./replay";
import { tone } from "./synthetic";

test("a wrong octave earns chroma credit only, and misses remain in the denominator", () => {
  const c = counts();
  scoreFrame(c, 220, 220);
  scoreFrame(c, 220, 110);
  scoreFrame(c, 220, 880);
  scoreFrame(c, 220, null);
  scoreFrame(c, 0, 220);
  scoreFrame(c, 0, null);
  expect(rates(c)).toMatchObject({
    rpa: 0.25,
    rca: 0.75,
    octaveRate: 0.5,
    falseAlarm: 0.5,
    recall: 0.75,
  });
  expect(rates(counts()).rpa).toBeNull();
});
test("confirmation requires an uninterrupted run within the note and retains missed notes", () => {
  const points = [60, 60.5, null, 60.2, 59.9, 60, 61].map((midi, ms) => ({ midi, ms }));
  expect(firstCorrect(points, 60, 1, 6, 3)).toBe(4);
  expect(firstCorrect(points, 60, 1, 5, 3)).toBeNull();
  expect(latency([null, null])).toMatchObject({ eligible: 2, missed: 2, ms: { p50: null } });
});
test("the first pair has different window centers but shares a single availability time", () => {
  const seen: number[][] = [];
  replay(new Float32Array(2304), 48000, (r) =>
    seen.push([Math.round(r.center * 48000), Math.round(r.delivered * 48000)]),
  );
  expect(seen).toEqual([
    [1024, 2304],
    [1280, 2304],
  ]);
});
test("the production indicator stays hidden in silence and fades after a held note", () => {
  for (const sr of [44100, 48000]) {
    const pcm = new Float32Array(sr * 2);
    expect(visibility(pcm, sr).anySec).toBe(0);
    pcm.set(tone(sr, 220, 1, 0.085));
    const visible = visibility(pcm, sr);
    expect(visible.appearances).toBe(1);
    expect(visible.fullSec).toBeGreaterThan(0.95);
    expect(visible.anySec).toBeGreaterThan(visible.fullSec);
    expect(visible.anySec).toBeLessThan(1.8);
  }
});

test("reference gaps are missing data, while explicit zeros count as silence", () => {
  const step = 256 / 44100;
  const at = referenceAt([
    [step, 220],
    [2 * step, 0],
    [4 * step, 440],
  ]);
  expect(at(0)).toBeNull();
  expect(at(1.1 * step)).toBe(220);
  expect(at(2 * step)).toBe(0);
  expect(at(3 * step)).toBeNull();
  expect(at(4 * step)).toBe(440);
  expect(at(5 * step)).toBeNull();
});
