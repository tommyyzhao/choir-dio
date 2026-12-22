import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { SongScore } from "../../src/shared/baml.js";
import {
  type Canvas2DContextLike,
  type CanvasElementLike,
  centsToGradientColor,
  computeDiatonicGrid,
  computeMeasureBarlines,
  computePixelsPerBeat,
  computeVerticalRange,
  findMagneticSnapBeat,
  NOW_LINE_RATIO,
  PALETTE,
  PitchRollRenderer,
} from "../../src/web/stage/renderer.js";

function loadFixture(name: string): SongScore {
  const path = resolve(process.cwd(), "fixtures", name);
  return JSON.parse(readFileSync(path, "utf8")) as SongScore;
}

function createMockCanvas() {
  const fillTexts: string[] = [];
  let lineStrokes = 0;
  let fills = 0;
  let measureCalls = 0;

  const ctx: Canvas2DContextLike = {
    save() {},
    restore() {},
    setTransform() {},
    clearRect() {},
    fillRect() {
      fills += 1;
    },
    strokeRect() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    arc() {},
    roundRect() {},
    fill() {
      fills += 1;
    },
    stroke() {
      lineStrokes += 1;
    },
    clip() {},
    rect() {},
    fillText(text: string) {
      fillTexts.push(text);
    },
    measureText(text: string) {
      measureCalls += 1;
      return { width: text.length * 7 };
    },
    setLineDash() {},
    fillStyle: "#000",
    strokeStyle: "#000",
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    globalAlpha: 1,
    font: "14px sans-serif",
    textAlign: "left",
    textBaseline: "middle",
  };

  const canvas: CanvasElementLike = {
    width: 390,
    height: 500,
    getContext(id: "2d") {
      return id === "2d" ? ctx : null;
    },
  };

  return {
    canvas,
    ctx,
    getCounts: () => ({ fillTexts, lineStrokes, fills, measureCalls }),
  };
}

// Private lyric-rail visibility check (verse 1, current score), exercised directly.
function railShown(renderer: PitchRollRenderer): boolean {
  const r = renderer as unknown as {
    prepared: { score: SongScore };
    hasVisibleLyricRail(s: SongScore, v: number): boolean;
  };
  return r.hasVisibleLyricRail(r.prepared.score, 1);
}

describe("PitchRollRenderer math & rendering", () => {
  const emmanuel = loadFixture("o-come-o-come-emmanuel.json");
  const oldHundredth = loadFixture("old-hundredth.json");
  const tallis = loadFixture("if-ye-love-me.json");

  it("computes tessitura auto-zoom for my-part and full SATB range", () => {
    const bassRange = computeVerticalRange(emmanuel, "Bass", "my-part");
    const sopRange = computeVerticalRange(emmanuel, "Soprano", "my-part");
    const fullRange = computeVerticalRange(emmanuel, "Bass", "full-satb");

    expect(bassRange.maxMidi).toBeLessThan(sopRange.maxMidi);
    expect(bassRange.maxMidi - bassRange.minMidi).toBeGreaterThanOrEqual(12);
    expect(fullRange.minMidi).toBeLessThanOrEqual(bassRange.minMidi);
    expect(fullRange.maxMidi).toBeGreaterThanOrEqual(sopRange.maxMidi);
    expect(fullRange.maxMidi - fullRange.minMidi).toBeGreaterThanOrEqual(16);
  });

  it("computes diatonic scale grid with Do and Sol anchors", () => {
    // E minor: E(4), F#(6), G(7), A(9), B(11), C(0), D(2)
    const lines = computeDiatonicGrid(52, 65, 4, "minor");
    const pcs = new Set(lines.map((l) => l.pitchClass));
    expect(pcs.has(4)).toBe(true); // Do (E)
    expect(pcs.has(11)).toBe(true); // Sol (B)
    expect(pcs.has(5)).toBe(false); // F natural not in E minor
    expect(pcs.has(1)).toBe(false); // C# not in E minor

    const doLine = lines.find((l) => l.midi === 64);
    const solLine = lines.find((l) => l.midi === 59);
    expect(doLine?.role).toBe("do");
    expect(doLine?.label).toBe("E4");
    expect(solLine?.role).toBe("sol");
    expect(solLine?.label).toBe("B3");
    expect(lines.some((l) => l.label.includes("Do") || l.label.includes("Sol"))).toBe(false);
  });

  it("offsets measure barlines cleanly by pickup_beats", () => {
    const barsWithPickup = computeMeasureBarlines(emmanuel, 0, 14);
    expect(barsWithPickup[0]).toEqual({ beat: 0, measureNumber: 0, isPickupStart: true });
    expect(barsWithPickup[1]).toEqual({ beat: 1, measureNumber: 1, isPickupStart: false });
    expect(barsWithPickup[2]).toEqual({ beat: 5, measureNumber: 2, isPickupStart: false });
    expect(barsWithPickup[3]).toEqual({ beat: 9, measureNumber: 3, isPickupStart: false });
    expect(barsWithPickup[4]).toEqual({ beat: 13, measureNumber: 4, isPickupStart: false });

    const barsNoPickup = computeMeasureBarlines(oldHundredth, 0, 12);
    expect(barsNoPickup.map((b) => b.beat)).toEqual([0, 4, 8, 12]);
    expect(barsNoPickup.map((b) => b.measureNumber)).toEqual([1, 2, 3, 4]);
  });

  it("uses the printed bar starts when a hymn has uneven bars", () => {
    const uneven = { ...emmanuel, bar_starts: [1, 7, 10] };
    expect(computeMeasureBarlines(uneven, 0, 14).map((b) => [b.beat, b.measureNumber])).toEqual([
      [0, 0],
      [1, 1],
      [7, 2],
      [10, 3],
    ]);
  });

  it("snaps magnetically to phrase starts and measure boundaries", () => {
    // Near pickup measure 1 barline (beat 1)
    expect(findMagneticSnapBeat(1.22, emmanuel)).toBe(1);
    // Near phrase 1 start (beat 12)
    expect(findMagneticSnapBeat(11.75, emmanuel)).toBe(12);
    // Mid-measure far from barline (barlines at 1 and 5 -> beat 3 stays 3)
    expect(findMagneticSnapBeat(3, emmanuel)).toBe(3);
    // Clamped bounds
    expect(findMagneticSnapBeat(-5, emmanuel)).toBe(0);
    expect(findMagneticSnapBeat(999, emmanuel)).toBe(emmanuel.total_beats);
  });

  it("maps cents delta along calm sage -> amber -> terracotta gradient and neutral on uncertain", () => {
    expect(centsToGradientColor(0, false)).toBe(PALETTE.sage);
    expect(centsToGradientColor(75, false)).toBe(PALETTE.amber);
    expect(centsToGradientColor(120, false)).toBe(PALETTE.terracotta);
    expect(centsToGradientColor(10, true)).toBe(PALETTE.neutralDot);
    expect(centsToGradientColor(null, false)).toBe(PALETTE.neutralDot);
  });

  it("renders pitch-roll, lyrics, trace, DPR scaling, and pointer drag-scrub cleanly", () => {
    const { canvas, getCounts } = createMockCanvas();
    const seeks: number[] = [];
    const renderer = new PitchRollRenderer(canvas, {
      onSeek: (b) => seeks.push(b),
    });

    renderer.resize(390, 560, 2);
    expect(canvas.width).toBe(780);
    expect(canvas.height).toBe(1120);

    renderer.setScore(emmanuel);
    expect(railShown(renderer)).toBe(true);

    // Push voiced, drift, off-pitch, and uncertain breath frames
    for (let i = 0; i < 6; i++) {
      const beat = i * 0.25;
      renderer.pushPitchFrame({
        timestampSec: i * 0.15,
        beat,
        detectedHz: 220,
        midiFloat: 57 + (i === 2 ? 0.5 : 0),
        confidence: i === 4 ? 0.2 : 0.94,
        rms: 0.08,
        targetMidi: 57,
        centsDelta: i === 2 ? 50 : i === 3 ? 95 : 5,
        zone: i === 4 ? "uncertain" : i === 2 ? "drift" : i === 3 ? "off-pitch" : "in-pocket",
        isOnsetGrace: false,
        isBleedUncertain: i === 4,
        phraseIndex: 0,
      });
    }
    expect(renderer.getTraceCount()).toBe(6);

    renderer.render({
      currentBeat: 2,
      myPart: "Tenor",
      zoomMode: "my-part",
      audibleParts: { Soprano: true, Alto: true, Tenor: false, Bass: true },
      activeVerseNumber: 1,
      activePhraseIndex: 0,
      loop: { startBeat: 0, endBeat: 12, phraseIndex: 0 },
      countInBeatsRemaining: 0,
      isPlaying: true,
    });

    const counts = getCounts();
    expect(counts.lineStrokes).toBeGreaterThan(10);
    expect(counts.fills).toBeGreaterThan(5);
    expect(counts.fillTexts.some((t) => t.includes("man-"))).toBe(true);
    expect(counts.fillTexts.some((t) => t === "E3" || t === "B3" || t === "E4")).toBe(true);
    expect(counts.fillTexts.some((t) => t.startsWith("Do") || t.startsWith("Sol"))).toBe(false);

    // Consecutive frame on the same score incurs zero measureText calls (cached Float32Array widths)
    const measuresBeforeSteadyFrame = counts.measureCalls;
    renderer.render({
      currentBeat: 2.25,
      myPart: "Tenor",
      zoomMode: "my-part",
      audibleParts: { Soprano: true, Alto: true, Tenor: false, Bass: true },
      activeVerseNumber: 1,
      activePhraseIndex: 0,
      loop: { startBeat: 0, endBeat: 12, phraseIndex: 0 },
      countInBeatsRemaining: 0,
      isPlaying: true,
    });
    expect(getCounts().measureCalls).toBe(measuresBeforeSteadyFrame);

    // Loop wrap / backward jump resets trace safely
    renderer.pushPitchFrame({
      timestampSec: 5,
      beat: 0,
      detectedHz: 220,
      midiFloat: 57,
      confidence: 0.9,
      rms: 0.08,
      targetMidi: 57,
      centsDelta: 0,
      zone: "in-pocket",
      isOnsetGrace: false,
      isBleedUncertain: false,
      phraseIndex: 0,
    });
    expect(renderer.getTraceCount()).toBe(1);

    // Drag-scrub right->left advances and magnetically snaps to phrase 1 (beat 12)
    const pxPerBeat = computePixelsPerBeat(390);
    renderer.handlePointerDown(200, 1, 10);
    renderer.handlePointerMove(200 - 1.9 * pxPerBeat, 1);
    const snapped = renderer.handlePointerUp(200 - 1.9 * pxPerBeat, 1);
    expect(snapped).toBe(12);
    expect(seeks).toEqual([12]);

    // Renders through-composed anthem cleanly + hides lyrics rail when lyrics_enabled is false
    renderer.setScore(tallis);
    renderer.render({
      currentBeat: 16,
      myPart: "Alto",
      zoomMode: "full-satb",
      audibleParts: { Soprano: true, Alto: true, Tenor: true, Bass: true },
      activeVerseNumber: 1,
      activePhraseIndex: 1,
      loop: null,
      countInBeatsRemaining: 1.5,
      isPlaying: false,
    });
    expect(railShown(renderer)).toBe(true);

    const suppressed: SongScore = { ...tallis, lyrics_enabled: false };
    renderer.setScore(suppressed);
    expect(railShown(renderer)).toBe(false);
  });

  it("omits non-final Amen bar, loops upcoming next-verse lyrics/notes seamlessly, removes tuning text, and stabilizes marker", () => {
    const { canvas, getCounts } = createMockCanvas();
    const seeks: number[] = [];
    const renderer = new PitchRollRenderer(canvas, {
      onSeek: (b) => seeks.push(b),
    });
    renderer.resize(390, 520, 2);

    const withAmen: SongScore = {
      ...oldHundredth,
      total_beats: 52,
      phrases: [
        ...oldHundredth.phrases,
        { index: 4, start_beat: 48, end_beat: 52, section_name: "Amen", caption: "A-men." },
      ],
      verses: oldHundredth.verses.map((v, i, arr) =>
        i === arr.length - 1
          ? {
              ...v,
              syllables: [
                ...v.syllables,
                { start_beat: 48, text: "A", hyphen_next: true },
                { start_beat: 50, text: "men.", hyphen_next: false },
              ],
            }
          : v,
      ),
    };
    renderer.setScore(withAmen);

    // Paused vocal frame (octave lower + slightly flat) drives live tuner WITHOUT stacking trace points
    renderer.pushPitchFrame(
      {
        timestampSec: 1.0,
        beat: 0,
        detectedHz: 190,
        midiFloat: 54.4, // ~12.6 semitones below G4 (67) -> octave-folded flat with 8vb badge
        confidence: 0.94,
        rms: 0.09,
        targetMidi: 67,
        centsDelta: -60,
        zone: "drift",
        isOnsetGrace: false,
        isBleedUncertain: false,
        phraseIndex: 0,
      },
      false,
      1.0,
    );
    expect(renderer.getTraceCount()).toBe(0);

    renderer.render({
      currentBeat: 47,
      myPart: "Soprano",
      zoomMode: "my-part",
      audibleParts: { Soprano: true, Alto: true, Tenor: true, Bass: true },
      activeVerseNumber: 1,
      activePhraseIndex: 3,
      loop: null,
      countInBeatsRemaining: 0,
      isPlaying: false,
      nowTimeSec: 1.1,
    });

    const textsV1 = getCounts().fillTexts;
    expect(textsV1).not.toContain("8vb");
    expect(textsV1).not.toContain("8va");
    // No tuning text telling the singer if they're in tune or higher/lower
    expect(textsV1.some((t) => t.includes("↑ higher") || t.includes("↓ lower"))).toBe(false);
    expect(textsV1.some((t) => t.includes("In Tune"))).toBe(false);
    // On non-final Verse 1, Amen is NOT shown; instead Verse 2 marker & opening lyric loop seamlessly in
    expect(textsV1.some((t) => /amen/i.test(t))).toBe(false);
    expect(textsV1).toContain("Verse 2");
    const v2FirstWord = withAmen.verses[1]?.syllables[0]?.text ?? "";
    expect(v2FirstWord.length).toBeGreaterThan(0);
    expect(textsV1.some((t) => t.startsWith(v2FirstWord))).toBe(true);

    // On the final verse (Verse 4), Amen phrase marker and Amen lyrics DO appear
    const beforeV4Count = textsV1.length;
    renderer.render({
      currentBeat: 47,
      myPart: "Soprano",
      zoomMode: "my-part",
      audibleParts: { Soprano: true, Alto: true, Tenor: true, Bass: true },
      activeVerseNumber: 4,
      activePhraseIndex: 3,
      loop: null,
      countInBeatsRemaining: 0,
      isPlaying: false,
      nowTimeSec: 1.15,
    });
    const textsV4 = getCounts().fillTexts.slice(beforeV4Count);
    expect(textsV4).toContain("Amen");
    expect(textsV4).toContain("men.");

    // Pitch marker stability: rejects a 1-frame spike and damps ±35¢ jitter smoothly
    renderer.clearTrace();
    const stableState = {
      currentBeat: 4,
      myPart: "Soprano" as const,
      zoomMode: "my-part" as const,
      audibleParts: { Soprano: true, Alto: true, Tenor: true, Bass: true },
      activeVerseNumber: 1,
      activePhraseIndex: 0,
      loop: null,
      countInBeatsRemaining: 0,
      isPlaying: true,
    };
    const visualTrack: number[] = [];
    for (let step = 0; step < 18; step++) {
      const t = 2.0 + step * 0.016;
      // Alternating ±35¢ jitter + a single-frame +3 semitone harmonic glitch at step 6
      const cents = step === 6 ? 300 : step % 2 === 0 ? 35 : -35;
      renderer.pushPitchFrame(
        {
          timestampSec: t,
          beat: 4 + step * 0.04,
          detectedHz: 440,
          midiFloat: 67 + cents / 100,
          confidence: 0.94,
          rms: 0.09,
          targetMidi: 67,
          centsDelta: cents,
          zone: Math.abs(cents) <= 40 ? "in-pocket" : "off-pitch",
          isOnsetGrace: false,
          isBleedUncertain: false,
          phraseIndex: 0,
        },
        true,
        t,
      );
      renderer.render({ ...stableState, nowTimeSec: t });
      if (step >= 4) {
        visualTrack.push(renderer.getVisualDisplayMidi());
      }
    }
    const maxVisualDeviationSemitones = Math.max(...visualTrack.map((m) => Math.abs(m - 67)));
    expect(maxVisualDeviationSemitones).toBeLessThan(0.25);

    // Natural verse wrap shifts trailing ink smoothly, preserves visual marker (zero blink), and clears hitEnds
    const visualBeforeWrap = renderer.getVisualDisplayMidi();
    const traceCountBeforeWrap = renderer.getTraceCount();
    expect(traceCountBeforeWrap).toBeGreaterThan(0);
    expect(renderer.getPhraseHitRatio(0, "Soprano")).toBeGreaterThan(0);
    renderer.handleVerseWrap(48);
    expect(renderer.getTraceCount()).toBe(traceCountBeforeWrap);
    expect(renderer.getVisualDisplayMidi()).toBe(visualBeforeWrap);
    expect(renderer.getPhraseHitRatio(0, "Soprano")).toBe(0);

    // Compact mobile landscape split height (<165px) auto-hides the lyric rail to maximize pitch height
    renderer.resize(390, 140, 2);
    expect(railShown(renderer)).toBe(false);
    renderer.resize(390, 520, 2);

    // Tap-to-seek on canvas (no drag, localX passed) jumps cleanly to tapped beat
    const tapX = 390 * NOW_LINE_RATIO + 4 * computePixelsPerBeat(390);
    renderer.handlePointerDown(200, 7, 8);
    const tapped = renderer.handlePointerUp(200, 7, tapX);
    expect(tapped).toBe(12);
    expect(seeks).toEqual([12]);
  });
});
