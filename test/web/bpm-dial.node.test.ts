import { describe, expect, it } from "vitest";
import {
  clampTempoScale,
  effectiveMusicalBpm,
  effectiveScoreUnitsPerMin,
  MAX_USER_BPM,
  MIN_USER_BPM,
  scoreUnitsPerBeat,
} from "../../src/shared/player-contracts.js";
import {
  applyDialAngleDelta,
  BPM_PER_REVOLUTION,
  bpmToDialArcFraction,
  dialVelocityMultiplier,
  stepBpm,
  wrapAngleDelta,
} from "../../src/web/ui/BpmDial.js";

describe("BpmDial infinite rotary math & compound-meter tempo helpers", () => {
  it("wraps angular deltas across the -PI/+PI seam without jumping", () => {
    // Crossing +PI -> -PI clockwise (e.g. +175 deg to -175 deg = +10 deg)
    const cw = wrapAngleDelta((-175 * Math.PI) / 180 - (175 * Math.PI) / 180);
    expect(cw).toBeCloseTo((10 * Math.PI) / 180, 6);

    // Crossing -PI -> +PI counter-clockwise (e.g. -175 deg to +175 deg = -10 deg)
    const ccw = wrapAngleDelta((175 * Math.PI) / 180 - (-175 * Math.PI) / 180);
    expect(ccw).toBeCloseTo((-10 * Math.PI) / 180, 6);

    // Zero and non-finite inputs
    expect(wrapAngleDelta(0)).toBe(0);
    expect(wrapAngleDelta(Number.NaN)).toBe(0);
  });

  it("rotates continuously across multiple full revolutions from 0 to 2000 BPM and back", () => {
    // Slow precision rotation: 1 full revolution (60 x 6-deg steps at 0.2s/step -> ~0.52 rad/s) = +60 BPM
    let bpm = 120;
    const stepRad = (6 * Math.PI) / 180;
    for (let i = 0; i < 60; i++) {
      const res = applyDialAngleDelta(bpm, stepRad, 0.2);
      bpm = res.nextBpm;
      expect(res.appliedDeltaRad).toBeCloseTo(stepRad, 6);
    }
    expect(bpm).toBeCloseTo(120 + BPM_PER_REVOLUTION, 4);

    // Keep spinning multiple revolutions until hitting 2000 BPM ceiling
    for (let i = 0; i < 120; i++) {
      const res = applyDialAngleDelta(bpm, Math.PI / 2, 0.05);
      bpm = res.nextBpm;
    }
    expect(bpm).toBe(MAX_USER_BPM);

    // Further clockwise spin at 2000 stays clamped with 0 applied visual travel
    const cappedUp = applyDialAngleDelta(bpm, 0.5, 0.05);
    expect(cappedUp.nextBpm).toBe(MAX_USER_BPM);
    expect(cappedUp.appliedDeltaRad).toBe(0);

    // Spin counter-clockwise across many turns all the way down to 0 BPM
    for (let i = 0; i < 120; i++) {
      const res = applyDialAngleDelta(bpm, -Math.PI / 2, 0.05);
      bpm = res.nextBpm;
    }
    expect(bpm).toBe(MIN_USER_BPM);

    const cappedDown = applyDialAngleDelta(bpm, -0.5, 0.05);
    expect(cappedDown.nextBpm).toBe(MIN_USER_BPM);
    expect(cappedDown.appliedDeltaRad).toBe(0);
  });

  it("applies velocity-adaptive gearing: 1x precision slow, accelerated fast", () => {
    expect(dialVelocityMultiplier(0.5)).toBe(1);
    expect(dialVelocityMultiplier(2.5)).toBe(1);
    expect(dialVelocityMultiplier(8)).toBeGreaterThan(2);
    expect(dialVelocityMultiplier(12)).toBeCloseTo(6, 5);
    expect(dialVelocityMultiplier(30)).toBeCloseTo(12, 5);
  });

  it("maps 0..2000 BPM onto a readable square-root visual halo arc and clamps steps", () => {
    expect(bpmToDialArcFraction(0)).toBe(0);
    expect(bpmToDialArcFraction(500)).toBeCloseTo(0.5, 5);
    expect(bpmToDialArcFraction(2000)).toBe(1);
    expect(bpmToDialArcFraction(9999)).toBe(1);
    expect(bpmToDialArcFraction(-50)).toBe(0);

    expect(stepBpm(120, 1)).toBe(121);
    expect(stepBpm(0, -10)).toBe(0);
    expect(stepBpm(1995, 50)).toBe(2000);
  });

  it("computes compound-meter scoreUnitsPerBeat and 0..2000 effective tempo cleanly", () => {
    expect(scoreUnitsPerBeat({ beats_per_measure: 4, beat_unit: 4 })).toBe(1);
    expect(scoreUnitsPerBeat({ beats_per_measure: 3, beat_unit: 4 })).toBe(1);
    expect(scoreUnitsPerBeat({ beats_per_measure: 3, beat_unit: 8 })).toBe(1);
    expect(scoreUnitsPerBeat({ beats_per_measure: 6, beat_unit: 8 })).toBe(3);
    expect(scoreUnitsPerBeat({ beats_per_measure: 9, beat_unit: 8 })).toBe(3);
    expect(scoreUnitsPerBeat({ beats_per_measure: 12, beat_unit: 8 })).toBe(3);

    expect(clampTempoScale(0)).toBe(0);
    expect(clampTempoScale(20)).toBe(20);
    expect(effectiveMusicalBpm(120, 0)).toBe(0);
    expect(effectiveMusicalBpm(120, 2000 / 120)).toBe(2000);
    expect(effectiveMusicalBpm(120, 50)).toBe(2000);

    // 12/8 at 120 dotted-quarter BPM = 360 eighth-note score units/min
    expect(
      effectiveScoreUnitsPerMin({ default_bpm: 120, beats_per_measure: 12, beat_unit: 8 }, 1),
    ).toBe(360);
    // 4/4 at 92 BPM = 92 quarter-note score units/min
    expect(
      effectiveScoreUnitsPerMin({ default_bpm: 92, beats_per_measure: 4, beat_unit: 4 }, 1),
    ).toBe(92);
  });
});
