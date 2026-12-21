import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { SongScore } from "../../src/shared/baml.js";
import type { PitchFrame } from "../../src/shared/player-contracts.js";
import {
  type Canvas2DContextLike,
  computePixelsPerBeat,
  PitchRollRenderer,
  type PitchRollRenderState,
  type StripElementLike,
} from "../../src/web/stage/renderer.js";

// No-op 2D context counting passes: a full background fill (strip) or a clearRect (layers).
function mock() {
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
  const anims: { from: string; to: string; duration: number; cancelled: boolean }[] = [];
  const canvas: StripElementLike = {
    width: 0,
    height: 0,
    style: { transform: "", width: "", visibility: "" },
    getContext: () => ctx,
    animate: (kf, opts) => {
      const a = {
        from: kf[0]?.transform ?? "",
        to: kf[1]?.transform ?? "",
        duration: opts.duration,
        cancelled: false,
        startTime: null as unknown,
        cancel() {
          a.cancelled = true;
        },
      };
      anims.push(a);
      return a;
    },
  };
  return { canvas, c, anims };
}

const score = JSON.parse(
  readFileSync(resolve(process.cwd(), "fixtures", "o-come-o-come-emmanuel.json"), "utf8"),
) as SongScore;

const ALL = { Soprano: true, Alto: true, Tenor: true, Bass: true };
const state = (over: Partial<PitchRollRenderState> = {}): PitchRollRenderState => ({
  currentBeat: 4.1,
  myPart: "Soprano",
  zoomMode: "my-part",
  audibleParts: ALL,
  activeVerseNumber: 1,
  activePhraseIndex: 0,
  loop: null,
  countInBeatsRemaining: 0,
  isPlaying: true,
  micActive: true,
  nowTimeSec: 10,
  ...over,
});

describe("PitchRollRenderer layered stage (strip + ink/labels + overlay)", () => {
  it("redraws the strip only on content changes and scrolls it on the compositor", () => {
    const ink = mock(); // main canvas = ink + fixed labels
    const strip = mock();
    const over = mock(); // Now line + orb
    const r = new PitchRollRenderer(ink.canvas);
    r.setOverlay(over.canvas);
    r.setStrip(strip.canvas);
    r.resize(390, 500, 3);
    expect(strip.canvas.style.width).toBe("520px"); // 390 + 130 px scroll room
    expect(strip.canvas.width).toBe(1040); // DPR capped at 2
    r.setScore(score);

    // Steady playback at 1.5 beats/s for 2 s, 60 fps.
    const bps = 1.5;
    let t = 10;
    let beat = 4.1;
    for (let f = 0; f < 120; f++) {
      r.render(state({ currentBeat: beat, nowTimeSec: t }));
      t += 1 / 60;
      beat += bps / 60;
    }
    // A handful of redraws (re-anchor every 130 px + note/syllable changes), never per frame.
    expect(strip.c.passes).toBeGreaterThan(1);
    expect(strip.c.passes).toBeLessThan(20);
    // Note changes repaint in place; the scroll restarts only when its room runs out (~1.6 s here).
    expect(strip.anims.length).toBeLessThanOrEqual(3);
    // Silent mic: ink/labels layer and Now line + meter drawn once, untouched after.
    expect(ink.c.passes).toBe(1);
    expect(over.c.passes).toBe(1);
    expect(ink.canvas.style.visibility).toBe("");
    // The scroll runs as a linear compositor animation at the audio tempo.
    const live = strip.anims.filter((a) => !a.cancelled);
    expect(live.length).toBe(1);
    const a = live[0];
    if (!a) throw new Error("no strip animation");
    const px = (s: string) => Number(/translate3d\((-?[\d.]+)px/.exec(s)?.[1]);
    const pxPerSec = ((px(a.from) - px(a.to)) / a.duration) * 1000;
    // Inline base = start keyframe, so a before-phase frame never flashes a stale position.
    expect(strip.canvas.style.transform).toBe(a.from);
    expect(pxPerSec).toBeCloseTo(bps * computePixelsPerBeat(390), 0);

    // Pause: animation cancelled, strip re-anchored at the beat with the labels baked in, and the
    // inkless main layer hidden (one compositor layer fewer per frame).
    const stripPlaying = strip.c.passes;
    r.render(state({ currentBeat: beat, nowTimeSec: t, isPlaying: false }));
    expect(strip.anims.every((x) => x.cancelled)).toBe(true);
    expect(strip.c.passes).toBe(stripPlaying + 1);
    expect(strip.canvas.style.transform).toBe("translate3d(0px,0,0)");
    expect(ink.canvas.style.visibility).toBe("hidden");

    // Voiced frames while playing redraw only the ink layer; the strip is left alone.
    const stripBefore = strip.c.passes;
    const inkBefore = ink.c.passes;
    const frame: PitchFrame = {
      timestampSec: t,
      beat,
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
    };
    const marker = { style: {} } as HTMLElement;
    r.setMarker(marker);
    expect(marker.hidden).toBe(true);
    r.pushPitchFrame({ ...frame, isBleedUncertain: true, zone: "uncertain" }, true, t);
    r.render(state({ currentBeat: beat, nowTimeSec: t, isPlaying: false }));
    expect(marker.hidden).toBe(true);
    const beforeVoiced = ink.c.passes;
    r.pushPitchFrame(frame, true, t);
    r.render(state({ currentBeat: beat, nowTimeSec: t, isPlaying: false }));
    expect(beforeVoiced).toBeGreaterThanOrEqual(inkBefore);
    expect(ink.c.passes).toBe(beforeVoiced + 1);
    expect(marker.hidden).toBe(false);
    expect(marker.style.transform).toContain("translate3d");
    r.render(state({ currentBeat: beat, nowTimeSec: t + 0.7, isPlaying: false }));
    expect(marker.hidden).toBe(true);
    r.pushPitchFrame(frame, true, t + 0.8);
    r.render(state({ currentBeat: beat, nowTimeSec: t + 0.8, isPlaying: false }));
    expect(marker.hidden).toBe(false);
    r.resetMarker();
    expect(marker.hidden).toBe(true);
    expect(ink.canvas.style.visibility).toBe("");
    expect(strip.c.passes).toBe(stripBefore);
  });
});
