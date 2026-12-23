import { expect, test } from "bun:test";
import { PART_NAMES } from "../../src/shared/baml.js";
import { WebAudioEngine } from "../../src/web/audio/engine.js";
import { loadOracle, loadSongs, random, same } from "./oracle.js";

const rust = loadOracle();
const songs = loadSongs();

const [first, seeds] = [Number(process.env.SEED ?? 1), Number(process.env.SEEDS ?? 1)];
test("plays exactly like the TypeScript engine", async () => {
  const setInterval = globalThis.setInterval;
  let compared = 0;
  for (const [n, song] of songs.entries()) {
    for (let seed = first; seed < first + seeds; seed++) {
      const rnd = random(n * 1000 + seed);
      const pick = <T>(list: readonly T[]) => list[Math.floor(rnd() * list.length)] as T;
      let log: unknown[] = [];
      let tick: (() => void) | null = null;
      globalThis.setInterval = ((f: () => void) => {
        tick = f;
        return 1;
      }) as never;
      const ctx = { currentTime: 5, state: "running", sampleRate: 48000, resume: async () => {} };
      const mixer = {
        ready: Promise.resolve(),
        note: (...a: unknown[]) => log.push(["note", ...a]),
        click: (...a: unknown[]) => log.push(["click", ...a]),
        gain: () => {},
        reverb: () => {},
        stop: () => log.push(["stop"]),
      };
      const engine = new WebAudioEngine(undefined, {
        createAudioContext: () => ctx as never,
        createMixer: () => mixer as never,
        fetchFn: null,
        visibilityTarget: null,
      });
      engine.onSongEnd(() => log.push(["ended"]));
      await engine.loadScore(song);
      rust("open", song);
      rust("cues");
      log = [];
      const trace: string[] = [];
      let repeated = false;
      const settings: Record<string, unknown> = { loop: null, loopSong: false };
      try {
        for (let step = 0; step < 60; step++) {
          const now = ctx.currentTime;
          const beat = rnd() * song.total_beats;
          const op = Math.floor(rnd() * 12);
          let did: unknown[] = [];
          if (op < 2) {
            const from = rnd() < 0.5 ? undefined : beat;
            did = ["play", from, now];
            await engine.play(from);
          } else if (op === 2) {
            did = ["pause", now];
            engine.pause();
          } else if (op === 3 && rnd() < 0.3) {
            did = ["stop"];
            engine.stop();
          } else if (op === 4) {
            did = ["seek", beat, now];
            engine.seek(beat);
          } else if (op === 5) {
            const verse = pick(song.verses)?.verse_number ?? 1;
            did = ["verse", verse, now];
            engine.setActiveVerse(verse);
          } else if (op === 6) {
            const start = beat * 0.9;
            const end = start + 1 + rnd() * 20;
            const patch = pick<Record<string, unknown>>([
              { tempoScale: 0.5 + rnd() },
              { loop: { startBeat: start, endBeat: end, phraseIndex: null } },
              { loop: null },
              { loopSong: rnd() < 0.5 },
              { countInEnabled: rnd() < 0.5 },
              { timbre: pick(["piano", "organ"]) },
            ]);
            // The old engine started over even when nothing changed.
            const key = Object.keys(patch)[0] as string;
            if (settings[key] === patch[key]) continue;
            settings[key] = patch[key];
            did = ["config", patch, now];
            const was = engine.getPlaybackSnapshot();
            engine.updateConfig(patch);
            // The old engine struck notes in the 180 ms it had already handed over a second time.
            if (was.status === "playing" && ("loop" in patch || "loopSong" in patch))
              repeated = true;
          } else if (op === 7) {
            const patch = pick<Record<string, unknown>>([
              { myPart: pick(PART_NAMES) },
              { scaffoldMode: pick(["solo", "lead", "blend", "off"]) },
              { audibleParts: Object.fromEntries(PART_NAMES.map((p) => [p, rnd() < 0.7])) },
            ]);
            did = ["config", patch, now];
            engine.updateConfig(patch);
          } else if (op === 8 && rnd() < 0.3) {
            did = ["cadence", now];
            engine.playVictoryCadence();
          } else if (op === 9 && rnd() < 0.3) {
            const part = pick(PART_NAMES);
            did = ["pitch", part, beat, now];
            await engine.playStartingPitch(part, beat);
          }
          trace.push(JSON.stringify(did));
          if (did.length) rust(...did);
          for (let i = 0; i < Math.floor(rnd() * 80); i++) {
            ctx.currentTime += 0.025 + rnd() * 0.01;
            if (engine.getPlaybackSnapshot().status !== "stopped" && tick) (tick as () => void)();
            rust("tick", ctx.currentTime);
          }
          const at = ctx.currentTime;
          const mine = rust("cues").filter((c: unknown[]) => c[0] !== "gain");
          const tidy = (list: unknown[][]) =>
            list.filter((c, i) => c[0] !== "stop" || list[i - 1]?.[0] !== "stop");
          if (repeated) {
            // Rebuild a shared state after the known difference.
            repeated = false;
            log = [];
            rust("stop");
            engine.stop();
            rust("cues");
            log = [];
            continue;
          }
          same(tidy(log as unknown[][]), tidy(mine), "cues");
          compared += mine.length;
          log = [];
          const s = engine.getPlaybackSnapshot();
          same([s.status, s.beat, s.verseNumber, s.countInBeatsRemaining], rust("at", at), "at");
          const verse = pick(song.verses)?.verse_number ?? 1;
          same(
            engine.getActiveAccompaniment(beat, undefined, verse),
            rust("target", beat, verse),
            "target",
          );
        }
      } catch (e) {
        throw new Error(`${song.slug} seed ${seed}: ${e}\n${trace.slice(-6).join("\n")}`);
      } finally {
        globalThis.setInterval = setInterval;
      }
    }
  }
  console.log(`${songs.length} songs, ${compared} orders compared`);
  expect(compared).toBeGreaterThan(100);
}, 60_000);
