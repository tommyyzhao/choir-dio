import { afterEach, describe, expect, it, vi } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import type { SongScore } from "../../src/shared/baml.js";
import type {
  AudioEngineConfig,
  SamplePackManifest,
  TimbreId,
} from "../../src/shared/player-contracts.js";
import {
  buildPlaySegments,
  collectArrangementSlices,
  collectScheduledSlices,
  computeAccompanimentAtBeat,
  computeCountInCues,
  computePartGain,
  DEFAULT_AUDIO_ENGINE_CONFIG,
  findAmenCodaStartBeat,
  mapPlayElapsedToScoreBeat,
  prepareScoreTimeline,
  resolveArrangementPosition,
  strikeOnce,
  VERSE_GAP_BEATS,
  WebAudioEngine,
} from "../../src/web/audio/engine.js";
import { type Mixer, pack as packRecording } from "../../src/web/audio/mixer.js";
import { SampleBank } from "../../src/web/audio/samples.js";
import { touchNote } from "../../src/web/audio/touch.js";

function loadFixture(name: string): SongScore {
  const raw = readFileSync(resolve(process.cwd(), "fixtures", name), "utf8");
  return JSON.parse(raw) as SongScore;
}

function createFakeAudioEnv() {
  let timeSec = 0;
  const notes: Array<{ id: number; line: number; midi: number; startSec: number; sec: number }> =
    [];

  const makeNode = () => ({
    connect: vi.fn(),
    disconnect: vi.fn(),
  });

  let ctxState: AudioContextState = "suspended";
  const ctx = {
    get state() {
      return ctxState;
    },
    get currentTime() {
      return timeSec;
    },
    destination: {} as AudioDestinationNode,
    resume: vi.fn(async () => {
      ctxState = "running";
    }),
    close: vi.fn(async () => {
      ctxState = "closed";
    }),
  } as unknown as AudioContext;

  let lastId = 0;
  const mixer = {
    output: makeNode(),
    ready: Promise.resolve(),
    add: vi.fn(async () => ++lastId),
    drop: vi.fn(),
    note: (id: number, line: number, midi: number, startSec: number, sec: number) =>
      notes.push({ id, line, midi, startSec, sec }),
    click: vi.fn(),
    gain: vi.fn(),
    reverb: vi.fn(),
    stop: vi.fn(),
  } as unknown as Mixer;

  return {
    ctx,
    mixer,
    notes,
    advanceTime(deltaSec: number) {
      timeSec += deltaSec;
    },
  };
}

describe("Recorded sample packs", () => {
  const root = resolve(process.cwd(), "public/samples/v2");
  const pack = (timbre: TimbreId) =>
    JSON.parse(readFileSync(resolve(root, timbre, "manifest.json"), "utf8")) as SamplePackManifest;

  it("covers the choir range with credited recordings and usable loops", () => {
    for (const timbre of ["piano", "organ"] as const) {
      expect(readFileSync(resolve(root, timbre, "ATTRIBUTION.txt"), "utf8")).toContain("CC BY");
      for (const sample of pack(timbre).samples) {
        expect(statSync(resolve(root, timbre, sample.url)).size).toBeGreaterThan(5_000);
        if (!sample.loop) continue;
        expect(sample.loop[1] - sample.loop[0]).toBeGreaterThan(0.9);
        expect(sample.loop[1]).toBeLessThan(sample.releaseAt);
      }
    }
    const organ = pack("organ").samples.map((s) => s.midi);
    expect(organ).toEqual(Array.from({ length: 49 }, (_, i) => 36 + i));
    for (const layer of ["soft", "full"]) {
      const roots = pack("piano").samples.filter((s) => s.layer === layer);
      expect(roots.map((s) => s.midi)).toEqual(Array.from({ length: 18 }, (_, i) => 33 + i * 3));
    }
  });

  it.each(["mixer", "mixer-plain"])("%s packs a recording to an eighth and plays it", (name) => {
    const wasm = readFileSync(resolve(process.cwd(), `src/web/audio/${name}.wasm`));
    const api = new WebAssembly.Instance(new WebAssembly.Module(wasm))
      .exports as unknown as Parameters<typeof packRecording>[0];
    const call = api as unknown as Record<string, (...args: unknown[]) => number>;
    const length = 48_000;
    const wave = Float32Array.from({ length }, (_, i) => 0.3 * Math.sin((i * Math.PI) / 100));
    const pcm = {
      length,
      numberOfChannels: 1,
      copyFromChannel: (into: Float32Array, _ch: number, at: number) =>
        into.set(wave.subarray(at, at + into.length)),
    } as unknown as AudioBuffer;
    const packed = packRecording(api, pcm);
    expect(packed.length).toBeLessThan((length * 8) / 7.7);

    call.init?.(48_000);
    const at = call.reserve?.(packed.length) ?? 0;
    new Uint8Array(api.memory.buffer).set(packed, at);
    call.load?.(1, 60, 0, 0, 0.9);
    call.note?.(1, 6, 60, 0, 0.5, 1);
    const heard: number[] = [];
    for (let frame = 0; frame < 12_800; frame += 128) {
      const out = call.render?.(frame) ?? 0;
      heard.push(...new Float32Array(api.memory.buffer, out, 128));
    }
    const delay = 192;
    for (let i = 1000; i < 12_000; i += 37) {
      expect(heard[i + delay]).toBeCloseTo((wave[i] ?? 0) * 1.2098, 1);
    }
  });

  it("fetches only what the score needs, by pitch and hammer layer, and drops the rest", async () => {
    const samples = [57, 60, 63].flatMap((midi) =>
      (["soft", "full"] as const).map((layer) => ({
        midi,
        layer,
        url: `${midi}-${layer}.m4a`,
        releaseAt: 6,
      })),
    );
    const fetchFn = vi.fn(async (url: string) =>
      url.endsWith("manifest.json")
        ? new Response(JSON.stringify({ timbre: "piano", samples }))
        : new Response(new Uint8Array([1])),
    );
    const env = createFakeAudioEnv();
    const bank = new SampleBank({ fetchFn });
    await bank.preload("piano", env.mixer, [
      { midi: 61, soft: false },
      { midi: 62, soft: true },
    ]);
    expect(fetchFn.mock.calls.map(([url]) => url.split("/").pop()).sort()).toEqual([
      "60-full.m4a",
      "63-soft.m4a",
      "manifest.json",
    ]);
    const held = () =>
      (env.mixer.add as ReturnType<typeof vi.fn>).mock.calls.map(([, entry]) => entry.url);
    const pick = (midi: number, soft: boolean) => held()[(bank.pick("piano", midi, soft) ?? 0) - 1];
    expect(pick(61, false)).toBe("60-full.m4a");
    expect(pick(62, true)).toBe("63-soft.m4a");
    expect(bank.pick("piano", 40)).toBeNull();

    await bank.preload("piano", env.mixer, [{ midi: 57, soft: true }]);
    expect(pick(57, true)).toBe("57-soft.m4a");
    expect(env.mixer.drop).toHaveBeenCalledTimes(2);
    expect(bank.pick("piano", 63)).toBeNull();

    // The next song opens before its audio starts, and two loads overlap: nothing may pile up.
    await bank.preload("piano", null, [{ midi: 60, soft: true }]);
    expect(pick(60, true)).toBe("60-soft.m4a");
    await Promise.all([1, 2].map(() => bank.preload("piano", null, [{ midi: 63, soft: false }])));
    const [added, dropped] = [env.mixer.add, env.mixer.drop].map(
      (fn) => (fn as ReturnType<typeof vi.fn>).mock.calls.length,
    );
    expect((added ?? 0) - (dropped ?? 0)).toBe(1);

    // A mixer that could not start gets the same recordings when it does.
    const add = env.mixer.add as ReturnType<typeof vi.fn>;
    add.mockImplementationOnce(async () => {
      throw new Error("offline");
    });
    await bank.preload("piano", env.mixer, [{ midi: 57, soft: false }]);
    expect(pick(57, false)).toBeUndefined();
    await bank.decodeCachedBytes("piano", env.mixer);
    expect(bank.pick("piano", 57)).not.toBeNull();
  });
});

describe("Pure score timing, gain matrix, loop seams, and accompaniment math", () => {
  it("enforces My Part + Guide ladder + independent S/A/T/B audibleParts", () => {
    const base: AudioEngineConfig = {
      ...DEFAULT_AUDIO_ENGINE_CONFIG,
      myPart: "Tenor",
      audibleParts: { Soprano: true, Alto: true, Tenor: true, Bass: true },
    };

    expect(computePartGain("Tenor", { ...base, scaffoldMode: "solo" })).toBe(1.0);
    expect(computePartGain("Soprano", { ...base, scaffoldMode: "solo" })).toBe(0);

    expect(computePartGain("Tenor", { ...base, scaffoldMode: "lead" })).toBeGreaterThan(
      computePartGain("Alto", { ...base, scaffoldMode: "lead" }),
    );
    expect(computePartGain("Alto", { ...base, scaffoldMode: "lead" })).toBeGreaterThan(0);

    expect(computePartGain("Soprano", { ...base, scaffoldMode: "blend" })).toBe(
      computePartGain("Bass", { ...base, scaffoldMode: "blend" }),
    );
    expect(computePartGain("Tenor", { ...base, scaffoldMode: "off" })).toBe(0);
    expect(computePartGain("Soprano", { ...base, scaffoldMode: "off" })).toBe(0.65);
    expect(computePartGain("Alto", { ...base, scaffoldMode: "off" })).toBe(0.65);
    expect(computePartGain("Bass", { ...base, scaffoldMode: "off" })).toBe(0.65);

    // Muting Alto isolates Tenor + Bass cleanly; muting My Part silences it without changing identity
    const muted: AudioEngineConfig = {
      ...base,
      scaffoldMode: "blend",
      audibleParts: { Soprano: false, Alto: false, Tenor: false, Bass: true },
    };
    expect(computePartGain("Tenor", muted)).toBe(0);
    expect(computePartGain("Bass", muted)).toBeGreaterThan(0);
  });

  it("plays the notes nobody sings in every mode except Only me", () => {
    const chord = [36, 41].map((midi) => ({
      start_beat: 1,
      duration_beat: 2,
      midi,
      articulated: true,
      phrase_index: 0,
    }));
    const prepared = prepareScoreTimeline({
      ...loadFixture("old-hundredth.json"),
      accompaniment: chord,
    });
    const window = { windowStartUnwrapped: 0, windowEndUnwrapped: 4, loopSong: false };
    const slices = collectArrangementSlices({ prepared, startArrangementBeat: 0, ...window });
    expect(slices.filter((n) => n.part === "Instrument").map((n) => n.midi)).toEqual([36, 41]);

    const heard = (scaffoldMode: AudioEngineConfig["scaffoldMode"], on = true) => {
      const audibleParts = { Soprano: on, Alto: on, Tenor: on, Bass: on };
      const config = { ...DEFAULT_AUDIO_ENGINE_CONFIG, scaffoldMode, audibleParts };
      const { activeMidis } = computeAccompanimentAtBeat(prepared, 2, config);
      const both = activeMidis.includes(36) && activeMidis.includes(41);
      expect(computePartGain("Instrument", config) > 0).toBe(both);
      return both;
    };
    expect((["lead", "blend", "off"] as const).map((mode) => heard(mode))).toEqual([
      true,
      true,
      true,
    ]);
    expect(heard("solo")).toBe(false);
    expect(heard("blend", false)).toBe(false);
  });

  it("gives a verse its own notes, and strikes a shared note once", () => {
    const song = loadFixture("o-come-o-come-emmanuel.json");
    const tune = song.parts.Soprano;
    const low = tune.map((n) => ({ ...n, midi: n.midi - 12 }));
    const prepared = prepareScoreTimeline({
      ...song,
      verse_music: [{ verses: [2], parts: { Soprano: tune, Alto: tune, Tenor: low, Bass: low } }],
    });
    const altoOf = (verse: number) => {
      const seg = prepared.segments.find((s) => s.verseNumber === verse);
      if (!seg) throw new Error(`no verse ${verse}`);
      return collectArrangementSlices({
        prepared,
        startArrangementBeat: seg.arrangementStart,
        windowStartUnwrapped: 0,
        windowEndUnwrapped: seg.endBeat,
        loopSong: false,
      });
    };
    const midis = (slices: ReturnType<typeof altoOf>, part: string) =>
      slices.filter((s) => s.part === part).map((s) => s.midi);
    expect(midis(altoOf(1), "Alto")).not.toEqual(midis(altoOf(1), "Soprano"));
    expect(midis(altoOf(2), "Alto")).toEqual(midis(altoOf(2), "Soprano"));
    expect(midis(altoOf(3), "Alto")).toEqual(midis(altoOf(1), "Alto"));

    const played = (config: Partial<AudioEngineConfig>) =>
      new Set(
        strikeOnce(altoOf(2), { ...DEFAULT_AUDIO_ENGINE_CONFIG, ...config }).map((s) => s.part),
      );
    expect(played({ myPart: "Alto", scaffoldMode: "lead" })).toEqual(new Set(["Alto", "Tenor"]));
    // Others: the singer's own line is silent, so someone else must strike the note.
    expect(played({ myPart: "Soprano", scaffoldMode: "off" })).toEqual(new Set(["Alto", "Tenor"]));
  });

  it("handles tied notes, pickup-aware count-in cues, and getActiveAccompaniment", () => {
    const emanuel = loadFixture("o-come-o-come-emmanuel.json");
    const prepared = prepareScoreTimeline(emanuel);

    // Soprano beat 8..12 is tied (beat 8 dur 1 articulated:true + beat 9 dur 3 articulated:false)
    const slices = collectScheduledSlices({
      prepared,
      playStartBeat: 0,
      windowStartUnwrapped: 8,
      windowEndUnwrapped: 12,
      loop: null,
    });
    const sopSlices = slices.filter((s) => s.part === "Soprano");
    expect(sopSlices).toHaveLength(1);
    expect(sopSlices[0]?.scoreStartBeat).toBe(8);
    expect(sopSlices[0]?.durationBeat).toBe(4);

    // At beat 9.5 (inside tied continuation), msSinceNoteOnset traces back to beat 8 at tempoScale 0.75
    const cfg: AudioEngineConfig = {
      ...DEFAULT_AUDIO_ENGINE_CONFIG,
      myPart: "Soprano",
      scaffoldMode: "lead",
      tempoScale: 0.75,
    };
    const acc = computeAccompanimentAtBeat(prepared, 9.5, cfg);
    expect(acc.myPartMidi).toBe(69);
    expect(acc.phraseIndex).toBe(0);
    expect(acc.activeMidis).toContain(69);
    expect(acc.accompanimentGain).toBeCloseTo(0.85, 5);
    const expectedMs = 1.5 * (60_000 / (emanuel.default_bpm * 0.75));
    expect(acc.msSinceNoteOnset).toBeCloseTo(expectedMs, 3);

    // In Other Parts Only ("off") mode, myPartMidi remains tracked while the 3 companion parts play
    const accOff = computeAccompanimentAtBeat(prepared, 0.5, { ...cfg, scaffoldMode: "off" });
    expect(accOff.myPartMidi).toBe(64);
    expect(accOff.activeMidis).toEqual([52, 55, 59]);
    expect(accOff.accompanimentGain).toBeCloseTo(0.65, 5);

    // Pickup count-in: emanuel has pickup_beats=1, beats_per_measure=4 (barlines at 1, 5, ...)
    const pickupCues = computeCountInCues(0, 4, 1);
    expect(pickupCues.map((c) => c.beat)).toEqual([-2, -1]);
    expect(pickupCues[0]?.accented).toBe(false);
    expect(pickupCues[0]?.playTonicCue).toBe(true);
    expect(pickupCues[1]?.accented).toBe(false);

    // Starting at beat 2 with pickup=0, beats_per_measure=4: beat -2 is beat 0 (downbeat!) -> accented
    const barCues = computeCountInCues(2, 4, 0);
    expect(barCues[0]?.accented).toBe(true);
    expect(barCues[1]?.accented).toBe(false);
  });

  it("wraps loop boundaries seamlessly without dropping or double-triggering notes", () => {
    const emanuel = loadFixture("o-come-o-come-emmanuel.json");
    const prepared = prepareScoreTimeline(emanuel);
    const loop = { startBeat: 12, endBeat: 24, phraseIndex: 1 };

    // Play window spanning end of phrase 1 (beat 23) across wrap back into beat 12..13
    const slices = collectScheduledSlices({
      prepared,
      playStartBeat: 12,
      windowStartUnwrapped: 11,
      windowEndUnwrapped: 13,
      loop,
    });
    const sopAtEnd = slices.find((s) => s.part === "Soprano" && s.unwrappedStartBeat < 12);
    const sopAtWrap = slices.find((s) => s.part === "Soprano" && s.unwrappedStartBeat >= 12);
    // Beat 21..24 already started at beat 20/21, so beat 23 shouldn't retrigger; wrapped beat 12 starts at unwrapped 12
    expect(sopAtEnd).toBeUndefined();
    expect(sopAtWrap?.scoreStartBeat).toBe(12);
    expect(sopAtWrap?.unwrappedStartBeat).toBe(12);

    // Regression: narrow scheduler lookahead windows inside a loop must preserve full note duration (no staccato!)
    const narrowLoopSlices = collectScheduledSlices({
      prepared,
      playStartBeat: 12,
      windowStartUnwrapped: 0,
      windowEndUnwrapped: 0.15,
      loop,
    });
    const sopLoopHead = narrowLoopSlices.find(
      (s) => s.part === "Soprano" && s.scoreStartBeat === 12,
    );
    expect(sopLoopHead).toBeDefined();
    expect(sopLoopHead?.durationBeat).toBeGreaterThanOrEqual(1);
    expect(sopLoopHead?.durationBeat).toBeCloseTo(
      prepared.parts.Soprano.find((n) => n.startBeat === 12)?.effectiveDurationBeat ?? 0,
      5,
    );

    expect(mapPlayElapsedToScoreBeat(12, 13, emanuel.total_beats, loop)).toBe(13);
    expect(mapPlayElapsedToScoreBeat(0, 25, emanuel.total_beats, loop)).toBe(13);
  });

  it("skips trailing Amen coda on verses 1..N-1 and plays it only on the final verse", () => {
    const base = loadFixture("old-hundredth.json");
    const withAmen: SongScore = {
      ...base,
      total_beats: 52,
      phrases: [
        ...base.phrases,
        { index: 4, start_beat: 48, end_beat: 52, section_name: "Amen", caption: "A-men." },
      ],
      parts: {
        Soprano: [
          ...base.parts.Soprano,
          { start_beat: 48, duration_beat: 2, midi: 67, articulated: true, phrase_index: 4 },
          { start_beat: 50, duration_beat: 2, midi: 67, articulated: true, phrase_index: 4 },
        ],
        Alto: [
          ...base.parts.Alto,
          { start_beat: 48, duration_beat: 2, midi: 60, articulated: true, phrase_index: 4 },
          { start_beat: 50, duration_beat: 2, midi: 59, articulated: true, phrase_index: 4 },
        ],
        Tenor: [
          ...base.parts.Tenor,
          { start_beat: 48, duration_beat: 2, midi: 55, articulated: true, phrase_index: 4 },
          { start_beat: 50, duration_beat: 2, midi: 55, articulated: true, phrase_index: 4 },
        ],
        Bass: [
          ...base.parts.Bass,
          { start_beat: 48, duration_beat: 2, midi: 48, articulated: true, phrase_index: 4 },
          { start_beat: 50, duration_beat: 2, midi: 43, articulated: true, phrase_index: 4 },
        ],
      },
      verses: base.verses.map((v, idx, arr) =>
        idx === arr.length - 1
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

    expect(findAmenCodaStartBeat(withAmen)).toBe(48);
    const { segments, totalArrangementBeats } = buildPlaySegments(withAmen);
    expect(segments).toHaveLength(4);
    expect(segments[0]?.endBeat).toBe(48);
    expect(segments[1]?.endBeat).toBe(48);
    expect(segments[2]?.endBeat).toBe(48);
    expect(segments[3]?.endBeat).toBe(52);
    expect(totalArrangementBeats).toBe(48 * 3 + 52 + 3 * VERSE_GAP_BEATS);
    expect(segments[1]?.arrangementStart).toBe(48 + VERSE_GAP_BEATS);

    const prepared = prepareScoreTimeline(withAmen);
    // Seam: end of Verse 1, silent gap, then Verse 2 beat 0 — NEVER scheduling Amen beat 48
    const gapSlices = collectArrangementSlices({
      prepared,
      startArrangementBeat: 0,
      windowStartUnwrapped: 48,
      windowEndUnwrapped: 48 + VERSE_GAP_BEATS - 0.01,
      loopSong: false,
    });
    expect(gapSlices).toHaveLength(0);
    const seamSlices = collectArrangementSlices({
      prepared,
      startArrangementBeat: 0,
      windowStartUnwrapped: 47.5,
      windowEndUnwrapped: 48.5 + VERSE_GAP_BEATS,
      loopSong: false,
    });
    expect(seamSlices.some((s) => s.scoreStartBeat >= 48)).toBe(false);
    const v2Head = seamSlices.find((s) => s.part === "Soprano" && s.scoreStartBeat === 0);
    expect(v2Head?.unwrappedStartBeat).toBeCloseTo(48 + VERSE_GAP_BEATS);
    // Verse 2 position holds at beat 0 during the gap
    expect(resolveArrangementPosition(segments, totalArrangementBeats, 49, false)).toMatchObject({
      beat: 0,
      segmentIndex: 1,
    });

    // Final verse DOES schedule the Amen coda!
    const finalStart = segments[3]?.arrangementStart ?? 0;
    const finalAmenSlices = collectArrangementSlices({
      prepared,
      startArrangementBeat: 0,
      windowStartUnwrapped: finalStart + 47.9,
      windowEndUnwrapped: finalStart + 52,
      loopSong: false,
    });
    expect(finalAmenSlices.some((s) => s.part === "Soprano" && s.scoreStartBeat === 48)).toBe(true);
    expect(finalAmenSlices.some((s) => s.part === "Soprano" && s.scoreStartBeat === 50)).toBe(true);

    // Non-strophic anthem keeps its single Amen playthrough intact
    const tallis = loadFixture("if-ye-love-me.json");
    const tallisSegments = buildPlaySegments(tallis);
    expect(tallisSegments.segments).toHaveLength(1);
    expect(tallisSegments.segments[0]?.endBeat).toBe(tallis.total_beats);
  });
});

describe("Human touch", () => {
  const score = loadFixture("o-come-o-come-emmanuel.json");
  const { parts } = prepareScoreTimeline(score);
  const play = (part: "Soprano" | "Bass", timbre: TimbreId, verseStart = 0) =>
    parts[part].map(({ note, effectiveEndBeat }) => {
      const next = parts[part].find((n) => Math.abs(n.startBeat - effectiveEndBeat) < 0.02)?.note;
      const written = (effectiveEndBeat - note.start_beat) * 0.6;
      const touch = touchNote({
        score,
        timbre,
        part,
        lead: "Soprano",
        midi: note.midi,
        beat: note.start_beat,
        durationBeat: effectiveEndBeat - note.start_beat,
        performedBeat: verseStart + note.start_beat,
        next,
        secPerBeat: 0.6,
      });
      return { ...touch, note, next, written };
    });
  const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;

  it("keeps the singer's part on the beat and never swallows a note", () => {
    for (const timbre of ["piano", "organ"] as const) {
      for (const n of play("Soprano", timbre)) {
        expect(Math.abs(n.onsetSec)).toBeLessThan(0.045);
        expect(n.written - n.gapSec).toBeGreaterThan(n.written * 0.69);
      }
      expect(Math.abs(mean(play("Soprano", timbre).map((n) => n.onsetSec)))).toBeLessThan(0.006);
    }
  });

  it("lets the melody lead, lifts repeated notes, and varies between verses only", () => {
    const melody = play("Soprano", "piano");
    const lag =
      mean(play("Bass", "piano").map((n) => n.onsetSec)) - mean(melody.map((n) => n.onsetSec));
    expect(lag).toBeGreaterThan(0.01);
    expect(lag).toBeLessThan(0.03);
    expect(melody.filter((n) => n.next?.midi === n.note.midi).every((n) => n.gapSec > 0)).toBe(
      true,
    );
    expect(melody.at(-1)?.gapSec).toBe(0);
    expect(play("Soprano", "piano")).toEqual(melody);
    expect(play("Soprano", "piano", 100).map((n) => n.onsetSec)).not.toEqual(
      melody.map((n) => n.onsetSec),
    );
    expect(new Set(play("Bass", "organ").map((n) => n.gain))).toEqual(new Set([1]));
  });
});

describe("WebAudioEngine transport lifecycle", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("runs pickup count-in, tempo scaling, loop wrap, visibility auto-pause, synth->sample upgrade, and song end", async () => {
    vi.useFakeTimers();
    const env = createFakeAudioEnv();
    const score = loadFixture("old-hundredth.json"); // 96 BPM, 48 beats

    const manifest: SamplePackManifest = {
      timbre: "piano",
      samples: [{ midi: 60, url: "60.m4a", layer: "full", releaseAt: 2 }],
    };
    const fakeFetch = vi.fn(async (url: string) => {
      if (url.endsWith("manifest.json")) {
        return new Response(JSON.stringify(manifest), { status: 200 });
      }
      return new Response(new Uint8Array([9, 8, 7]), { status: 200 });
    });

    const visibilityListeners = new Set<() => void>();
    const visibilityTarget = {
      visibilityState: "visible",
      addEventListener: (_: string, fn: () => void) => visibilityListeners.add(fn),
      removeEventListener: (_: string, fn: () => void) => visibilityListeners.delete(fn),
    };

    const engine = new WebAudioEngine(
      { countInEnabled: true, scaffoldMode: "lead" },
      {
        createAudioContext: () => env.ctx,
        createMixer: () => env.mixer,
        fetchFn: fakeFetch,
        visibilityTarget,
      },
    );

    const stateEvents: Array<
      Partial<ReturnType<WebAudioEngine["getPlaybackSnapshot"]>> & Record<string, unknown>
    > = [];
    engine.onStateChange((patch) => stateEvents.push(patch));
    const onEnd = vi.fn();
    engine.onSongEnd(onEnd);

    // Prevent background preload in loadScore from resolving before we test synth fallback
    await engine.loadScore(score);
    await engine.play(0);

    // 1. Resumed AudioContext for iOS Safari unlock and started 2-beat breath count-in
    expect(env.ctx.resume).toHaveBeenCalled();
    const snap0 = engine.getPlaybackSnapshot();
    expect(snap0.status).toBe("counting-in");
    expect(snap0.countInBeatsRemaining).toBeCloseTo(2, 4);
    expect(snap0.beat).toBeCloseTo(-2, 4);

    // Advance 1 beat (96 BPM -> 0.625s/beat)
    env.advanceTime(0.625);
    vi.advanceTimersByTime(25);
    const snap1 = engine.getPlaybackSnapshot();
    expect(snap1.status).toBe("counting-in");
    expect(snap1.countInBeatsRemaining).toBeCloseTo(1, 3);
    expect(snap1.beat).toBeCloseTo(-1, 3);

    // Advance past count-in into playing (total 1.875s -> beat 1.0)
    env.advanceTime(1.25);
    vi.advanceTimersByTime(25);
    const snap2 = engine.getPlaybackSnapshot();
    expect(snap2.status).toBe("playing");
    expect(snap2.countInBeatsRemaining).toBe(0);
    expect(snap2.beat).toBeCloseTo(1, 3);

    // Change tempo mid-playback to 50%: beat must remain at 1.0 without jumping!
    engine.updateConfig({ tempoScale: 0.5 });
    expect(engine.getPlaybackSnapshot().beat).toBeCloseTo(1, 3);

    // Advance 1.25s at 48 BPM (0.8 beats/sec) -> +1.0 beat -> beat 2.0
    env.advanceTime(1.25);
    vi.advanceTimersByTime(25);
    expect(engine.getPlaybackSnapshot().beat).toBeCloseTo(2, 3);

    // Visibility change auto-pauses cleanly
    visibilityTarget.visibilityState = "hidden";
    for (const fn of visibilityListeners) fn();
    expect(engine.getPlaybackSnapshot().status).toBe("paused");
    expect(engine.getPlaybackSnapshot().beat).toBeCloseTo(2, 3);

    // playStartingPitch works even in acapella off mode
    engine.updateConfig({ scaffoldMode: "off" });
    const notesBefore = env.notes.length;
    await engine.playStartingPitch("Bass");
    const notesAfter = env.notes.length;
    expect(notesAfter).toBeGreaterThan(notesBefore);

    // Resume playback at loop [0, 12] -> wraps seamlessly and never ends song
    engine.updateConfig({
      tempoScale: 1,
      scaffoldMode: "blend",
      loop: { startBeat: 0, endBeat: 12, phraseIndex: 0 },
    });
    await engine.play(10);
    env.advanceTime(1.25); // skip 2-beat count-in
    vi.advanceTimersByTime(25);
    env.advanceTime(2.5); // +4 beats from beat 10 -> wraps across 12 to beat 2
    vi.advanceTimersByTime(25);
    expect(engine.getPlaybackSnapshot().beat).toBeCloseTo(2, 3);
    expect(onEnd).not.toHaveBeenCalled();

    const loopNow = engine.getPlaybackSnapshot().contextTimeSec;
    expect(engine.getPlaybackSnapshot(undefined, loopNow - 1.5).beat).toBeCloseTo(11.6, 3);
    expect(engine.getPlaybackSnapshot().beat).toBeCloseTo(2, 3);
    // Check zero-latency synth fallback before preload finishes, then decoded sample upgrade
    expect(env.notes.some((n) => n.id < 0)).toBe(true);
    await engine.preloadTimbre("piano");
    expect(stateEvents.some((ev) => ev.samplesLoaded === true)).toBe(true);
    await engine.playStartingPitch("Bass");
    expect(env.notes.some((n) => n.id > 0)).toBe(true);

    // Disable loop mid-iteration -> beat stays at ~2, then advance 1 full verse (48 beats) -> auto-advances to Verse 2!
    engine.updateConfig({ loop: null });
    expect(engine.getPlaybackSnapshot().beat).toBeCloseTo(2, 3);
    expect(engine.getPlaybackSnapshot().verseNumber).toBe(1);
    env.advanceTime(30); // +48 beats -> inside verse gap, holding Verse 2 beat 0
    vi.advanceTimersByTime(25);
    expect(onEnd).not.toHaveBeenCalled();
    expect(engine.getPlaybackSnapshot().status).toBe("playing");
    expect(engine.getPlaybackSnapshot().verseNumber).toBe(2);
    expect(engine.getPlaybackSnapshot().beat).toBeCloseTo(0, 3);

    // Advance remaining 3 verses + gaps (+148 beats = 92.5s) -> reaches end of Verse 4 and fires onSongEnd
    env.advanceTime(93);
    vi.advanceTimersByTime(25);
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(engine.getPlaybackSnapshot().status).toBe("stopped");

    // Pre-play seek is honored when play() is called without explicit fromBeat
    engine.updateConfig({ countInEnabled: false, loopSong: true });
    engine.seek(16);
    await engine.play();
    expect(engine.getPlaybackSnapshot().status).toBe("playing");
    expect(engine.getPlaybackSnapshot().beat).toBeCloseTo(16, 3);

    // Whole-song loop wraps from end of Verse 4 back to Verse 1 beat 0 without calling onEnd
    engine.setActiveVerse(4);
    const beforeSeek = engine.playbackAnchorSec;
    env.advanceTime(0.1);
    engine.seek(44);
    expect(engine.playbackAnchorSec).toBeGreaterThan(beforeSeek);
    env.advanceTime(5); // +8 beats -> wraps across beat 48 into Verse 1 beat 4
    vi.advanceTimersByTime(25);
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(engine.getPlaybackSnapshot().status).toBe("playing");
    expect(engine.getPlaybackSnapshot().verseNumber).toBe(1);
    expect(engine.getPlaybackSnapshot().beat).toBeCloseTo(4, 3);

    // 0 BPM freezes playback in place without NaN/Infinity, then resumes smoothly when dialed up
    engine.updateConfig({ tempoScale: 0 });
    expect(engine.getPlaybackSnapshot().beat).toBeCloseTo(4, 3);
    env.advanceTime(5);
    vi.advanceTimersByTime(25);
    expect(engine.getPlaybackSnapshot().status).toBe("playing");
    expect(engine.getPlaybackSnapshot().beat).toBeCloseTo(4, 3);

    // Dial up to 2000 BPM (high speed) and verify finite progression without throwing
    engine.updateConfig({ tempoScale: 2000 / score.default_bpm });
    env.advanceTime(0.12); // 2000 BPM = 33.333 beats/sec -> +4.0 beats -> beat 8
    vi.advanceTimersByTime(25);
    expect(engine.getPlaybackSnapshot().beat).toBeCloseTo(8, 2);

    await engine.dispose();
  });

  it("plays 12/8 compound meter at dotted-quarter BPM (3 eighth-note score units per musical beat)", async () => {
    vi.useFakeTimers();
    const base = loadFixture("old-hundredth.json");
    const compoundScore: SongScore = {
      ...base,
      slug: "mighty-lord-compound-test",
      beats_per_measure: 12,
      beat_unit: 8,
      pickup_beats: 0,
      default_bpm: 120,
      total_beats: 24,
      is_strophic: false,
      verses: [{ verse_number: 1, syllables: [] }],
      phrases: [{ index: 0, start_beat: 0, end_beat: 24, caption: "Test", section_name: "Verse" }],
      parts: {
        Soprano: [
          { start_beat: 0, duration_beat: 6, midi: 62, articulated: true, phrase_index: 0 },
          { start_beat: 6, duration_beat: 6, midi: 64, articulated: true, phrase_index: 0 },
          { start_beat: 12, duration_beat: 12, midi: 66, articulated: true, phrase_index: 0 },
        ],
        Alto: [{ start_beat: 0, duration_beat: 24, midi: 57, articulated: true, phrase_index: 0 }],
        Tenor: [{ start_beat: 0, duration_beat: 24, midi: 54, articulated: true, phrase_index: 0 }],
        Bass: [{ start_beat: 0, duration_beat: 24, midi: 50, articulated: true, phrase_index: 0 }],
      },
    };

    const env = createFakeAudioEnv();
    const engine = new WebAudioEngine(
      { countInEnabled: true, scaffoldMode: "lead" },
      {
        createAudioContext: () => env.ctx,
        createMixer: () => env.mixer,
        fetchFn: null,
        visibilityTarget: null,
      },
    );
    await engine.loadScore(compoundScore);
    await engine.play(0);

    // 2 dotted-quarter count-in beats = 6 eighth-note score units at 120 BPM (0.5s per dotted-quarter)
    const snap0 = engine.getPlaybackSnapshot();
    expect(snap0.status).toBe("counting-in");
    expect(snap0.countInBeatsRemaining).toBeCloseTo(2, 4);
    expect(snap0.beat).toBeCloseTo(-6, 4);

    // After 1.0s (2 dotted-quarter beats), count-in completes and beat is 0
    env.advanceTime(1.0);
    vi.advanceTimersByTime(25);
    const snapStart = engine.getPlaybackSnapshot();
    expect(snapStart.status).toBe("playing");
    expect(snapStart.beat).toBeCloseTo(0, 3);

    // After 2.0s at 120 dotted-quarter BPM (= 360 eighth-notes/min = 6 eighth-notes/sec),
    // 1 full 12/8 measure (12 eighth-note score units) has elapsed!
    env.advanceTime(2.0);
    vi.advanceTimersByTime(25);
    expect(engine.getPlaybackSnapshot().beat).toBeCloseTo(12, 3);

    await engine.dispose();
  });
});
