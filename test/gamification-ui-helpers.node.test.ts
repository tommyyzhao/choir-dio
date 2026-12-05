import { describe, expect, it } from "bun:test";
import type { HomePulse, PartName, PartPracticeCount } from "../src/shared/baml.js";
import { type MedalTier, medalRingDashOffset, medalTierLabel } from "../src/web/ui/MedalBadge.js";
import {
  computeRoseWindowState,
  DEFAULT_ROSE_TARGET_PER_PART,
  formatRoseStatusLine,
} from "../src/web/ui/RoseWindow.js";

function makePulse(byPart: PartPracticeCount[], total?: number): HomePulse {
  const computedTotal = total ?? byPart.reduce((sum, entry) => sum + Math.max(0, entry.count), 0);
  return {
    service_slug: "2026-05-03",
    service_label: "Easter 5",
    total_parts_rehearsed: computedTotal,
    by_part: byPart,
    display_text: `${computedTotal} runs this week`,
  };
}

describe("MedalBadge pure helpers", () => {
  it("returns plain-English labels for every medal tier", () => {
    const cases: ReadonlyArray<readonly [MedalTier, string]> = [
      [0, ""],
      [1, "Played"],
      [2, "Silver"],
      [3, "Gold"],
      [4, "Mastered"],
    ];

    for (const [tier, expected] of cases) {
      expect(medalTierLabel(tier)).toBe(expected);
    }
  });

  it("computes clamped SVG stroke-dashoffset for hero accuracy rings", () => {
    const circumference = 200;
    expect(medalRingDashOffset(0, circumference)).toBeCloseTo(200, 6);
    expect(medalRingDashOffset(50, circumference)).toBeCloseTo(100, 6);
    expect(medalRingDashOffset(85, circumference)).toBeCloseTo(30, 6);
    expect(medalRingDashOffset(100, circumference)).toBeCloseTo(0, 6);

    // Clamps out-of-range and non-finite inputs safely
    expect(medalRingDashOffset(-15, circumference)).toBeCloseTo(200, 6);
    expect(medalRingDashOffset(140, circumference)).toBeCloseTo(0, 6);
    expect(medalRingDashOffset(Number.NaN, circumference)).toBeCloseTo(200, 6);
    expect(medalRingDashOffset(75, -10)).toBe(0);
  });
});

describe("RoseWindow pure helpers", () => {
  it("handles zero counts and empty by_part gracefully", () => {
    const state = computeRoseWindowState(makePulse([]));

    expect(state.targetPerPart).toBe(DEFAULT_ROSE_TARGET_PER_PART);
    expect(state.allFourActive).toBe(false);
    expect(state.activeCount).toBe(0);
    expect(state.totalRuns).toBe(0);
    expect(state.quietParts).toEqual(["Soprano", "Alto", "Tenor", "Bass"]);
    expect(state.statusLine).toBe("Sing a run to light your section");

    for (const entry of state.parts) {
      expect(entry.count).toBe(0);
      expect(entry.fillRatio).toBe(0);
      expect(entry.active).toBe(false);
    }
  });

  it("lights a single active section warmly and lists the remaining quiet parts", () => {
    const pulse = makePulse([{ part: "Soprano", count: 1 }]);
    const state = computeRoseWindowState(pulse);

    expect(state.allFourActive).toBe(false);
    expect(state.activeCount).toBe(1);
    expect(state.totalRuns).toBe(1);
    expect(state.byPart.Soprano.count).toBe(1);
    expect(state.byPart.Soprano.active).toBe(true);
    expect(state.byPart.Soprano.fillRatio).toBeCloseTo(0.5, 6);
    expect(state.byPart.Alto.fillRatio).toBe(0);
    expect(state.quietParts).toEqual(["Alto", "Tenor", "Bass"]);
    expect(state.statusLine).toBe("Waiting on Alto, Tenor & Bass");
  });

  it("follows the sqrt fill curve and clamps at 1.0 once reaching targetPerPart", () => {
    const pulse = makePulse([
      { part: "Soprano", count: 1 },
      { part: "Alto", count: 2 },
      { part: "Tenor", count: 3 },
      { part: "Bass", count: 12 },
    ]);
    const state = computeRoseWindowState(pulse, 4);

    expect(state.byPart.Soprano.fillRatio).toBeCloseTo(Math.sqrt(1 / 4), 6);
    expect(state.byPart.Alto.fillRatio).toBeCloseTo(Math.sqrt(2 / 4), 6);
    expect(state.byPart.Tenor.fillRatio).toBeCloseTo(Math.sqrt(3 / 4), 6);
    expect(state.byPart.Bass.fillRatio).toBe(1);

    // Custom targetPerPart scales the sqrt curve cleanly
    const scaled = computeRoseWindowState(
      makePulse([
        { part: "Soprano", count: 1 },
        { part: "Alto", count: 4 },
        { part: "Tenor", count: 9 },
        { part: "Bass", count: 16 },
      ]),
      9,
    );
    expect(scaled.byPart.Soprano.fillRatio).toBeCloseTo(1 / 3, 6);
    expect(scaled.byPart.Alto.fillRatio).toBeCloseTo(2 / 3, 6);
    expect(scaled.byPart.Tenor.fillRatio).toBe(1);
    expect(scaled.byPart.Bass.fillRatio).toBe(1);
  });

  it("activates the glowing center rosette when all 4 parts have at least one run", () => {
    const pulse = makePulse([
      { part: "Soprano", count: 1 },
      { part: "Alto", count: 1 },
      { part: "Tenor", count: 1 },
      { part: "Bass", count: 1 },
    ]);
    const state = computeRoseWindowState(pulse);

    expect(state.allFourActive).toBe(true);
    expect(state.activeCount).toBe(4);
    expect(state.quietParts).toEqual([]);
    expect(state.totalRuns).toBe(4);
    expect(state.statusLine).toBe("All 4 parts rehearsing!");
  });

  it("formats warm co-op quiet-part invites cleanly for 1 or 2 missing sections", () => {
    const twoQuiet = computeRoseWindowState(
      makePulse([
        { part: "Soprano", count: 3 },
        { part: "Alto", count: 2 },
        { part: "Tenor", count: 0 },
        { part: "Bass", count: 0 },
      ]),
    );
    expect(twoQuiet.quietParts).toEqual(["Tenor", "Bass"]);
    expect(twoQuiet.statusLine).toBe("Waiting on Tenor & Bass");

    const oneQuiet = computeRoseWindowState(
      makePulse([
        { part: "Soprano", count: 2 },
        { part: "Alto", count: 1 },
        { part: "Tenor", count: 4 },
      ]),
    );
    expect(oneQuiet.quietParts).toEqual(["Bass"]);
    expect(oneQuiet.statusLine).toBe("Waiting on Bass");

    const customLine = formatRoseStatusLine(false, ["Soprano", "Tenor"] as PartName[]);
    expect(customLine).toBe("Waiting on Soprano & Tenor");
  });

  it("sanitizes negative counts and non-positive targets safely", () => {
    const pulse = makePulse(
      [
        { part: "Soprano", count: -3 },
        { part: "Alto", count: 2 },
      ],
      -5,
    );
    const state = computeRoseWindowState(pulse, 0);

    expect(state.targetPerPart).toBe(DEFAULT_ROSE_TARGET_PER_PART);
    expect(state.byPart.Soprano.count).toBe(0);
    expect(state.byPart.Soprano.fillRatio).toBe(0);
    expect(state.byPart.Alto.count).toBe(2);
    expect(state.byPart.Alto.fillRatio).toBeCloseTo(Math.SQRT1_2, 6);
    expect(state.totalRuns).toBe(2);
  });
});
