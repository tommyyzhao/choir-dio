import { expect, test } from "bun:test";
import { PART_NAMES, type SongScore } from "../../src/shared/baml.js";
import type { PitchFrame } from "../../src/shared/player-contracts.js";
import {
  centsToGradientColor,
  PitchRollRenderer,
  type PitchRollRenderState,
} from "../../src/web/stage/renderer.js";
import { getPartColors, getVesperPalette } from "../../src/web/theme/palettes.js";
import { DESIGN_STYLES } from "../../src/web/theme/styles.js";
import { loadOracle, loadSongs, random } from "./oracle.js";

const rust = loadOracle();
const songs = loadSongs();
// No song here has captions instead of words, or no words at all.
const plain =
  songs.find((s) => s.verses.length > 1 && s.pickup_beats > 0) ?? (songs[0] as SongScore);
songs.push(
  {
    ...plain,
    slug: "captions",
    mode: "dorian",
    lyrics_enabled: true,
    verses: plain.verses.map((v) => ({ ...v, syllables: [] })),
    phrases: plain.phrases.map((p, i) => ({ ...p, caption: i % 2 ? ` Line ${i} ` : null })),
  },
  {
    ...plain,
    slug: "wordless",
    mode: "lydian",
    lyrics_enabled: false,
    verses: [],
    // Phrases near bar lines, which compete for a tap.
    phrases: plain.phrases.map((p, i) => ({
      ...p,
      start_beat: plain.pickup_beats + (2 * i + 1) * plain.beats_per_measure + 0.5,
    })),
  },
);
const [first, seeds] = [Number(process.env.SEED ?? 1), Number(process.env.SEEDS ?? 2)];
const themes = DESIGN_STYLES.map((s) => s.canvasTheme);

/** A 2D context that logs what would be seen: each fill, stroke and text with the state it uses. */
class Canvas {
  width = 390;
  height = 460;
  style = { width: "", transform: "" };
  log: unknown[][] = [];
  look = {
    fillStyle: "#000000",
    strokeStyle: "#000000",
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    globalAlpha: 1,
    font: "10px sans-serif",
    textAlign: "start",
    textBaseline: "alphabetic",
    transform: [1, 0, 0, 1, 0, 0],
    clip: [] as unknown[],
  };
  path: unknown[] = [];
  saved: (typeof this.look)[] = [];
  parentElement?: unknown;
  constructor() {
    for (const key of Object.keys(this.look) as (keyof typeof this.look)[]) {
      if (key === "transform" || key === "clip") continue;
      Object.defineProperty(this, key, {
        get: () => this.look[key],
        set: (v) => ((this.look as Record<string, unknown>)[key] = v),
      });
    }
  }
  take() {
    const { log } = this;
    this.log = [];
    return log;
  }
  getContext() {
    return this as never;
  }
  measureText(text: string) {
    return { width: text.length * 6 };
  }
  save() {
    this.saved.push({ ...this.look });
  }
  restore() {
    this.look = this.saved.pop() as typeof this.look;
  }
  setTransform(...m: number[]) {
    this.look.transform = m;
  }
  beginPath() {
    this.path = [];
  }
  private paint(what: string, data: unknown[], ...keys: (keyof typeof this.look)[]) {
    const { transform, clip, globalAlpha } = this.look;
    this.log.push([what, ...data, ...keys.map((k) => this.look[k]), globalAlpha, transform, clip]);
  }
  clearRect(...r: number[]) {
    this.log.push(["clear", ...r, this.look.transform]);
  }
  fillRect(...r: number[]) {
    this.paint("rect", r, "fillStyle");
  }
  fill() {
    this.paint("fill", this.path, "fillStyle");
  }
  stroke() {
    this.paint("stroke", this.path, "strokeStyle", "lineWidth", "lineCap", "lineJoin");
  }
  clip() {
    this.look.clip = [...this.look.clip, ...this.path];
  }
  fillText(...t: unknown[]) {
    this.paint("text", t, "fillStyle", "font", "textAlign", "textBaseline");
  }
  moveTo(...a: number[]) {
    this.path.push("move", ...a);
  }
  lineTo(...a: number[]) {
    this.path.push("line", ...a);
  }
  quadraticCurveTo(...a: number[]) {
    this.path.push("curve", ...a);
  }
  roundRect(...a: number[]) {
    this.path.push("round", ...a);
  }
  rect(...a: number[]) {
    this.path.push("box", ...a);
  }
}

/** Codes of `paint.rs`: name and number of arguments. */
const OPS: Record<number, [string, number]> = {
  1: ["save", 0],
  2: ["restore", 0],
  3: ["setTransform", 6],
  4: ["clearRect", 4],
  5: ["fillRect", 4],
  7: ["beginPath", 0],
  9: ["moveTo", 2],
  10: ["lineTo", 2],
  11: ["quadraticCurveTo", 4],
  13: ["roundRect", 5],
  14: ["fill", 0],
  15: ["stroke", 0],
  16: ["clip", 0],
  17: ["rect", 4],
};
const NUMBERS: Record<number, string> = { 18: "lineWidth", 19: "globalAlpha" };
const WORDS: Record<number, string> = {
  30: "fillStyle",
  31: "strokeStyle",
  32: "font",
  33: "textAlign",
  34: "textBaseline",
  35: "lineCap",
  36: "lineJoin",
};

function draw(canvas: Canvas, list: number[], words: string[]) {
  // biome-ignore lint/suspicious/noExplicitAny: called by name
  const ctx = canvas as any;
  for (let i = 0; i < list.length; ) {
    const code = list[i++] as number;
    const op = OPS[code];
    if (op) {
      ctx[op[0]](...list.slice(i, i + op[1]));
      i += op[1];
    } else if (code in NUMBERS) ctx[NUMBERS[code] as string] = list[i++];
    else if (code in WORDS) ctx[WORDS[code] as string] = words[list[i++] as number];
    else if (code === 40 || code === 41) {
      const count = code - 37;
      ctx.fillText(words[list[i] as number], ...list.slice(i + 1, i + count));
      i += count;
    } else throw new Error(`unknown code ${code}`);
  }
}

/** The page around the canvases, as either side leaves it. */
class Page {
  stage = new Canvas();
  strip = new Canvas();
  ink = new Canvas();
  scrolls: { from: number; to: number; ms: number; start: number; on: boolean }[] = [];
  box = {
    style: { transform: "", width: "" },
    animate: (keys: { transform: string }[], o: { duration: number }) => {
      const [from, to] = keys.map((k) => px(k.transform)) as [number, number];
      const run = { from, to, ms: o.duration, start: 0, on: true };
      this.scrolls.push(run);
      return {
        set startTime(at: number) {
          run.start = at;
        },
        cancel: () => {
          run.on = false;
        },
      };
    },
  };
  tag = { textContent: "" };
  marker = {
    hidden: true,
    style: {} as Record<string, string>,
    dataset: {} as Record<string, string>,
    firstElementChild: this.tag,
  };

  obey(orders: unknown[][]) {
    for (const [what, a, b, c, d] of orders as [string, never, never, never, never][]) {
      const { style, dataset } = this.marker;
      if (what === "size") {
        const canvas = this[a as "strip"];
        canvas.width = b;
        canvas.height = c;
        if (d !== null) canvas.style.width = `${d}px`;
      } else if (what === "stop") {
        const run = this.scrolls.at(-1);
        expect(run?.on).toBe(true);
        if (run) run.on = false;
      } else if (what === "shift") this.box.style.transform = `translate3d(${-a}px,0,0)`;
      else if (what === "scroll") {
        this.box.style.transform = `translate3d(${-a}px,0,0)`;
        this.scrolls.push({ from: -a, to: -b, ms: c, start: d, on: true });
      } else if (what === "shown") this.marker.hidden = !a;
      else if (what === "y") style.transform = `translate3d(0,${a}px,0)`;
      else if (what === "color") {
        style.color = a;
        style.borderColor = b;
      } else if (what === "opacity") style.opacity = String(a);
      else if (what === "below") dataset.below = String(a);
      else if (what === "octave") {
        dataset.octave = a;
        if (b) this.tag.textContent = b;
      } else throw new Error(what);
    }
  }

  /** Everything visible that is not on a canvas, and what was painted since the last call. */
  seen() {
    const { hidden, style, dataset } = this.marker;
    const canvases = [this.stage, this.strip, this.ink];
    return {
      sizes: canvases.map((c) => [c.width, c.height, c.style.width]),
      box: px(this.box.style.transform || "(0px"),
      runs: this.scrolls.slice(-2).map((s) => ({ ...s })),
      count: this.scrolls.length,
      marker: [
        hidden,
        Number(/,(-?[\d.]+)px/.exec(style.transform ?? "")?.[1] ?? 0),
        style.color,
        style.borderColor,
        Number(style.opacity ?? 1),
        dataset.below ?? "false",
        dataset.octave ?? "",
        this.tag.textContent,
      ],
      stage: this.stage.take(),
      strip: this.strip.take(),
      ink: this.ink.take(),
    };
  }
}
const px = (transform: string) => Number(/\((-?[\d.e-]+)px/.exec(transform)?.[1]);

/** Drawing travels as 32-bit floats. */
function near(a: unknown, b: unknown, path: string): void {
  if (typeof a === "number" && typeof b === "number") {
    if (Math.abs(a - b) <= 2e-3 || Object.is(a, b)) return;
  } else if (Array.isArray(a) && Array.isArray(b)) {
    for (let i = 0; i < Math.max(a.length, b.length); i++) near(a[i], b[i], `${path}.${i}`);
    return;
  } else if (a && b && typeof a === "object" && typeof b === "object") {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)]))
      near((a as never)[k], (b as never)[k], `${path}.${k}`);
    return;
  } else if ((a ?? null) === (b ?? null)) return;
  throw new Error(`${path}: ${JSON.stringify(a)} is not ${JSON.stringify(b)}`);
}

type Expected = { call: unknown[]; old?: unknown };

/** One rehearsal on the old renderer, with the calls that repeat it on the new one. */
function rehearse(song: SongScore, seed: number, steps: number) {
  const rnd = random(seed);
  const chance = (p: number) => rnd() < p;
  const pick = <T>(list: readonly T[]) => list[Math.floor(rnd() * list.length)] as T;
  const page = new Page();
  let preview: number | null = null;
  const old = new PitchRollRenderer(page.stage as never, {
    onScrubStateChange: (_, beat) => {
      preview = beat;
    },
  });
  page.strip.parentElement = page.box;
  old.setOverlay(page.ink as never);
  old.setStrip(page.strip as never);
  old.setMarker(page.marker as never);
  const log: Expected[] = [];
  const both = (call: unknown[], answer?: unknown) =>
    log.push({ call: ["roll", ...call], old: answer });
  both(["new"]);

  let now = 1 + rnd() * 1000;
  let dark = chance(0.5);
  let singing = false;
  let midi = 60;
  let speed = 1.5;
  const state: PitchRollRenderState = {
    currentBeat: 0,
    myPart: pick(PART_NAMES),
    zoomMode: "my-part",
    audibleParts: { Soprano: true, Alto: true, Tenor: true, Bass: true },
    activeVerseNumber: song.verses[0]?.verse_number ?? 1,
    activePhraseIndex: 0,
    loop: null,
    loopSong: false,
    countInBeatsRemaining: 0,
    isPlaying: false,
  };
  const render = () => {
    state.palette = getVesperPalette(dark ? "dark" : "light");
    state.canvasTheme = themes[dark ? 1 : 0];
    state.nowTimeSec = now;
    const wanted = old.wantsFrame();
    old.render(state);
    const { palette, canvasTheme, audibleParts, ...plain } = state;
    both(["render", plain, now, dark], {
      wanted,
      wants: old.wantsFrame(),
      scrolls: old.scrollsItself,
      trace: old.getTraceCount(),
      ...page.seen(),
    });
  };
  const resize = () => {
    const size = [120 + rnd() * 1500, chance(0.2) ? 120 + rnd() * 60 : 150 + rnd() * 700];
    const dpr = pick([1, 2, 3, 1.5]);
    old.resize(size[0] as number, size[1] as number, dpr);
    both(["resize", ...size, dpr]);
  };
  const push = (playing: boolean) => {
    const notes = song.parts[state.myPart];
    const beat = Math.max(0, state.currentBeat - rnd() * 0.2);
    const note = notes.find((n) => beat < n.start_beat + n.duration_beat && beat >= n.start_beat);
    if (chance(0.04)) {
      // In tune, somewhat off, a wrong note, or an octave or two away.
      midi = (note?.midi ?? 60) + pick([0, 0, 0, 0.5, -0.6, 1.1, 3, -12, 12, -24]);
    }
    const heard = chance(0.05) ? null : midi + (rnd() - 0.5) * pick([0.1, 0.3, 1]);
    const target = note && chance(0.95) ? note.midi : null;
    const cents =
      heard === null || target === null
        ? null
        : ((((heard - target + 6) % 12) + 12) % 12) * 100 - 600;
    const echo = chance(0.05);
    const off = Math.abs(cents ?? 0);
    const zone =
      cents === null || echo
        ? "uncertain"
        : off <= 40
          ? "in-pocket"
          : off <= 75
            ? "drift"
            : "off-pitch";
    const frame: PitchFrame = {
      timestampSec: now,
      beat,
      detectedHz: null,
      midiFloat: heard,
      confidence: 1,
      rms: 0.1,
      targetMidi: target,
      centsDelta: cents,
      zone,
      isOnsetGrace: chance(0.1),
      isBleedUncertain: echo,
      phraseIndex: 0,
    };
    old.pushPitchFrame(frame, playing, now);
    both(["push", frame, playing, now]);
  };

  render();
  if (chance(0.7)) resize();
  push(false);
  render();
  old.setScore(song);
  both(["open", song]);

  for (let step = 0; step < steps; step++) {
    const op = Math.floor(rnd() * 20);
    if (op < 3) {
      state.isPlaying = !state.isPlaying;
      state.countInBeatsRemaining = state.isPlaying && chance(0.4) ? 1 + rnd() * 3 : 0;
    } else if (op === 3) state.currentBeat = rnd() * song.total_beats;
    else if (op === 4) state.currentBeat = pick([0, Math.max(0, song.total_beats - rnd() * 5)]);
    else if (op === 5) state.myPart = pick(PART_NAMES);
    else if (op === 6) state.zoomMode = pick(["my-part", "full-satb"]);
    else if (op === 7) dark = !dark;
    else if (op === 8) state.loopSong = !state.loopSong;
    else if (op === 9) {
      const from = rnd() * song.total_beats;
      state.loop = chance(0.5)
        ? null
        : { startBeat: from, endBeat: from + 1 + rnd() * 12, phraseIndex: null };
    } else if (op === 10) state.activeVerseNumber = pick(song.verses)?.verse_number ?? 1;
    else if (op === 11) resize();
    else if (op === 12) speed = pick([0.3, 1, 1.5, 2, 4]);
    else if (op === 13) {
      const phrase = pick(song.phrases)?.index ?? 0;
      both(["ratio", phrase, state.myPart], old.getPhraseHitRatio(phrase, state.myPart));
      old.markPhraseGolden(phrase);
      both(["golden", phrase], old.isPhraseGolden(phrase));
    } else if (op === 14) {
      if (chance(0.4)) {
        old.resetGoldenPhrases();
        both(["ungold"]);
      } else if (chance(0.3)) {
        old.clearTrace();
        both(["clear"]);
      } else if (chance(0.5)) {
        old.clearInkAndHits();
        both(["clear ink"]);
      } else {
        old.resetMarker();
        both(["reset marker"]);
      }
    } else if (op === 15 && song.verses.length > 1) {
      // The next verse begins.
      const at = song.verses.findIndex((v) => v.verse_number === state.activeVerseNumber);
      const last = [...song.verses].sort((a, b) => a.verse_number - b.verse_number);
      state.activeVerseNumber = last[(at + 1) % last.length]?.verse_number ?? 1;
      state.currentBeat = rnd() * 0.1;
      old.handleVerseWrap(findAmen(song));
      both(["wrap"]);
    } else if (op >= 16 && op < 18) {
      // A drag or a tap, sometimes with a second finger.
      let x = 50 + rnd() * 300;
      old.handlePointerDown(x, 1, state.currentBeat);
      both(["down", x, 1, state.currentBeat]);
      for (let i = Math.floor(rnd() * 8); i > 0; i--) {
        x += (rnd() - 0.5) * pick([4, 120]);
        const id = chance(0.1) ? 2 : 1;
        old.handlePointerMove(x, id);
        both(["move", x, id], preview);
        now += 0.016;
        render();
      }
      if (chance(0.15)) {
        old.handlePointerCancel(1);
        both(["cancel", 1]);
      } else {
        const local = rnd() * 390;
        const to = old.handlePointerUp(x, 1, local);
        both(["up", x, 1, local], to);
        if (to !== null) state.currentBeat = to;
      }
    } else singing = !singing;

    for (let f = Math.floor(rnd() * (state.isPlaying ? 40 : 6)); f >= 0; f--) {
      const dt = chance(0.02) ? 0.3 + rnd() * 0.5 : 1 / 60 + (rnd() - 0.5) * 0.004;
      now += dt;
      if (state.countInBeatsRemaining > 0)
        state.countInBeatsRemaining = Math.max(0, state.countInBeatsRemaining - dt * speed);
      else if (state.isPlaying) state.currentBeat += dt * speed;
      const { loop } = state;
      if (loop && state.currentBeat > loop.endBeat) state.currentBeat = loop.startBeat;
      if (state.currentBeat > song.total_beats) state.currentBeat = 0;
      const phrase = song.phrases.findIndex(
        (p) => state.currentBeat >= p.start_beat && state.currentBeat < p.end_beat,
      );
      state.activePhraseIndex = Math.max(0, phrase);
      if (singing)
        for (let i = Math.floor(rnd() * 4); i > 0; i--)
          push(state.isPlaying && state.countInBeatsRemaining === 0);
      render();
    }
  }
  return log;
}

// The page passes the start of the Amen, which the new view knows by itself.
const { findAmenCodaStartBeat: findAmen } = await import("../../src/web/audio/engine.js");

test("draws exactly like the TypeScript pitch view", () => {
  let [frames, drawn, orders, numbers] = [0, 0, 0, 0];
  const seenWords = new Set<string>();
  const kinds = new Set<unknown>();
  const passes = { stage: 0, strip: 0, ink: 0 };
  for (const [n, song] of songs.entries()) {
    for (let seed = first; seed < first + seeds; seed++) {
      const log = rehearse(song, n * 1000 + seed, Number(process.env.STEPS ?? 40));
      const answers = rust("all", ...log.map((l) => l.call));
      const page = new Page();
      const words: string[] = [];
      for (const [i, { call, old }] of log.entries()) {
        const mine = answers[i];
        const where = () => {
          const calls = log.slice(Math.max(0, i - 5), i + 1).map((l) => l.call.slice(0, 5));
          const text = calls.map((c) => JSON.stringify(c).slice(0, 400)).join("\n");
          return `${song.slug} seed ${seed} call ${i}\n${text}`;
        };
        try {
          if (call[1] !== "render") {
            if (old !== undefined) near(old, mine, String(call[1]));
            continue;
          }
          words.push(...mine.words);
          page.obey(mine.orders);
          for (const [what] of mine.orders) kinds.add(what);
          for (const word of mine.words) seenWords.add(word);
          const before = page.scrolls.length;
          for (const layer of ["stage", "strip", "ink"] as const) {
            draw(page[layer], mine[layer], words);
            expect(page[layer].saved.length).toBe(0);
            if (mine[layer].length) passes[layer]++;
            numbers += mine[layer].length;
          }
          expect(page.scrolls.length).toBe(before);
          const { wanted, wants, scrolls, trace } = mine;
          const seen = page.seen();
          near(old, { wanted, wants, scrolls, trace, ...seen }, "render");
          frames++;
          orders += mine.orders.length;
          drawn += seen.stage.length + seen.strip.length + seen.ink.length;
        } catch (e) {
          throw new Error(`${e}\n${where()}`);
        }
      }
    }
  }
  console.log(
    `${songs.length} songs, ${frames} frames, ${drawn} painted shapes (${numbers} numbers), ` +
      `${orders} orders; repaints: ${JSON.stringify(passes)}`,
  );
  if (!process.env.RULES_SONGS) {
    // The sessions reach every kind of order, gold phrases, captions and the next verse.
    expect(kinds.size).toBe(10);
    for (const word of ["#D99B26", "#B87E14", "#F5C96B", "#FFD97D", "Line 1", "Verse 2", "3"])
      expect(seenWords).toContain(word);
  }
  expect(drawn).toBeGreaterThan(10_000);
}, 120_000);

test("lets go of the score at the same beats", () => {
  for (const song of songs) {
    const old = new PitchRollRenderer(new Page().stage as never);
    old.setScore(song);
    const olds: unknown[] = [];
    const calls: unknown[][] = [["new"], ["open", song]];
    for (let x = 100; x > -700; x -= 1.7) {
      old.handlePointerDown(100, 1, 0);
      olds.push(old.handlePointerUp(x, 1, 200));
      calls.push(["down", 100, 1, 0], ["up", x, 1, 200]);
    }
    const mine = rust("all", ...calls.map((c) => ["roll", ...c])) as unknown[];
    near(
      olds,
      mine.filter((_, i) => i > 1 && i % 2 === 1),
      song.slug,
    );
  }
});

test("has the colours of the TypeScript themes", () => {
  for (const dark of [false, true]) {
    for (const part of PART_NAMES) {
      const c = getPartColors(part, getVesperPalette(dark ? "dark" : "light"));
      const { isDark, ...colors } = themes[dark ? 1 : 0] as (typeof themes)[0];
      const cents = Array.from({ length: 141 }, (_, i) => (i === 0 ? null : i - 1));
      near(
        [
          [
            c.main,
            c.soft,
            c.border,
            c.glow,
            c.ribbonFill,
            c.ribbonActiveFill,
            c.otherFill,
            c.label,
          ],
          c.hueDeg,
          c.rgb,
          isDark,
          Object.values(colors),
          cents.map((v) => centsToGradientColor(v, false, dark)),
        ],
        rust("roll", "colors", part, dark),
        `${part} ${dark}`,
      );
    }
  }
});
