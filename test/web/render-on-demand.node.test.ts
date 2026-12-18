import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { SongScore } from "../../src/shared/baml.js";
import type { PitchFrame } from "../../src/shared/player-contracts.js";
import {
  type Canvas2DContextLike,
  type CanvasElementLike,
  PitchRollRenderer,
  type PitchRollRenderState,
} from "../../src/web/stage/renderer.js";

// Counts draw passes on a no-op 2D context: a stage pass starts with the full background fill,
// a layer pass (overlay, ink, strip-less fixed layer) with clearRect.
function mockCanvas() {
  const c = { passes: 0 };
  const noop = () => {};
  const ctx = new Proxy(
    { measureText: (t: string) => ({ width: t.length * 7 }) } as Record<string, unknown>,
    {
      get: (target, key) =>
        key === "clearRect"
          ? () => {
              c.passes += 1;
            }
          : key === "fillRect"
            ? (x: number, y: number, w: number, h: number) => {
                if (x === 0 && y === 0 && w >= 100 && h >= 100) c.passes += 1;
              }
            : key in target
              ? target[key as string]
              : noop,
      set: (target, key, value) => {
        target[key as string] = value;
        return true;
      },
    },
  ) as unknown as Canvas2DContextLike;
  const canvas: CanvasElementLike = { width: 0, height: 0, getContext: () => ctx };
  return { canvas, c };
}

const score = JSON.parse(
  readFileSync(resolve(process.cwd(), "fixtures", "o-come-o-come-emmanuel.json"), "utf8"),
) as SongScore;

const ALL = { Soprano: true, Alto: true, Tenor: true, Bass: true };

function state(over: Partial<PitchRollRenderState> = {}): PitchRollRenderState {
  return {
    currentBeat: 4,
    myPart: "Soprano",
    zoomMode: "my-part",
    audibleParts: ALL,
    activeVerseNumber: 1,
    activePhraseIndex: 0,
    loop: null,
    countInBeatsRemaining: 0,
    isPlaying: false,
    micActive: true,
    nowTimeSec: 10,
    ...over,
  };
}

function frame(over: Partial<PitchFrame> = {}): PitchFrame {
  return {
    timestampSec: 10,
    beat: 4,
    detectedHz: 392,
    midiFloat: 67,
    confidence: 0.95,
    rms: 0.08,
    targetMidi: 67,
    centsDelta: 3,
    zone: "in-pocket",
    isOnsetGrace: false,
    isBleedUncertain: false,
    phraseIndex: 0,
    ...over,
  };
}

describe("PitchRollRenderer render-on-demand", () => {
  it("skips identical paused frames, repaints only the Now-line overlay for a live voice", () => {
    const base = mockCanvas();
    const over = mockCanvas();
    const r = new PitchRollRenderer(base.canvas);
    r.setOverlay(over.canvas);
    r.resize(390, 500, 3);
    expect(base.canvas.width).toBe(780); // DPR capped at 2
    expect(over.canvas.width).toBe(160);
    r.setScore(score);

    r.render(state());
    expect(base.c.passes).toBe(1);
    r.render(state({ nowTimeSec: 10.016 }));
    r.render(state({ nowTimeSec: 10.032 }));
    expect(base.c.passes).toBe(1); // nothing changed: no redraw
    expect(r.wantsFrame()).toBe(false);

    // Silent, pitchless mic frames while paused change nothing.
    r.pushPitchFrame(
      frame({ midiFloat: null, detectedHz: null, rms: 0, zone: "uncertain" }),
      false,
      10.04,
    );
    expect(r.wantsFrame()).toBe(false);

    // Voiced frame while paused: overlay only, keeps animating until the orb fades (~0.55s).
    const overBefore = over.c.passes;
    r.pushPitchFrame(frame(), false, 10.05);
    expect(r.wantsFrame()).toBe(true);
    r.render(state({ nowTimeSec: 10.05 }));
    expect(base.c.passes).toBe(1);
    expect(over.c.passes).toBe(overBefore + 1);
    r.render(state({ nowTimeSec: 10.066 }));
    expect(over.c.passes).toBe(overBefore + 2);
    for (let t = 10.08; t < 11.5; t += 0.016) r.render(state({ nowTimeSec: t }));
    expect(r.wantsFrame()).toBe(false);
    const settled = over.c.passes;
    r.render(state({ nowTimeSec: 11.6 }));
    expect(over.c.passes).toBe(settled);
    expect(base.c.passes).toBe(1);

    // Any state change (seek, theme, part...) repaints the stage once.
    r.render(state({ currentBeat: 5, nowTimeSec: 11.7 }));
    expect(base.c.passes).toBe(2);
    r.render(state({ currentBeat: 5, nowTimeSec: 11.72 }));
    expect(base.c.passes).toBe(2);

    // Playback scrolls every frame.
    r.render(state({ currentBeat: 5, isPlaying: true, nowTimeSec: 11.74 }));
    r.render(state({ currentBeat: 5.02, isPlaying: true, nowTimeSec: 11.76 }));
    expect(base.c.passes).toBe(4);
    expect(r.wantsFrame()).toBe(true);
  });

  it("without an overlay, a live voice repaints the whole stage", () => {
    const base = mockCanvas();
    const r = new PitchRollRenderer(base.canvas);
    r.resize(390, 500, 2);
    r.setScore(score);
    r.render(state());
    r.pushPitchFrame(frame(), false, 10.05);
    r.render(state({ nowTimeSec: 10.05 }));
    expect(base.c.passes).toBe(2);
  });
});
