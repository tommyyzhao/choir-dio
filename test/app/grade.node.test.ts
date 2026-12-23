import { expect, test } from "bun:test";
import { PART_NAMES, type PitchSample } from "../../src/shared/baml.js";
import { effectiveScoreUnitsPerMin } from "../../src/shared/player-contracts.js";
import { computeRunInsights } from "../../src/web/state/insights.js";
import { alignUnreportedLatency, scoreSamplesLocally } from "../../src/web/state/session.js";
import { loadOracle, loadSongs, random, same } from "./oracle.js";

const rust = loadOracle();

test("grades exactly like the TypeScript recap", () => {
  const tiers = new Set<number>();
  const tips = new Set<string | undefined>();
  for (const [n, song] of loadSongs().entries()) {
    rust("open", song);
    for (let seed = 0; seed < 6; seed++) {
      const rnd = random(n * 100 + seed);
      const pick = <T>(list: readonly T[]) => list[Math.floor(rnd() * list.length)] as T;
      const part = pick(PART_NAMES);
      const [skill, bias, silent] = [rnd() * 90, (rnd() - 0.5) * 50, rnd() * rnd()];
      const until = rnd() < 0.7 ? 1 : rnd();
      const samples: PitchSample[] = [];
      for (const note of song.parts[part]) {
        if (note.start_beat > song.total_beats * until) break;
        for (let b = 0.01; b < note.duration_beat; b += 0.06 + rnd() * 0.01) {
          const off = bias + (rnd() - 0.5) * skill * 2 + (rnd() < 0.1 ? 1200 : 0);
          samples.push({
            beat: Math.round((note.start_beat + b) * 1000) / 1000,
            midi_target: note.midi,
            detected_hz: rnd() < silent ? null : 440 * 2 ** ((note.midi - 69 + off / 100) / 12),
            confidence: rnd() < 0.05 ? 0.4 : 0.9,
            phrase_index: note.phrase_index,
            ms_since_note_onset: b < 0.1 ? 0 : b * 600,
            is_bleed_uncertain: rnd() < 0.03,
          });
        }
      }
      const mode = pick(["solo", "lead", "blend", "off"] as const);
      const tempo = pick([0.7, 0.92, 1, 1.2]);
      const isLoop = rnd() < 0.2;
      const next = rnd() < 0.5 ? "next" : null;
      const phraseScores = scoreSamplesLocally(samples, song.phrases);
      const sum = (k: "voiced_frames" | "in_pocket_frames") =>
        phraseScores.reduce((a, s) => a + s[k], 0);
      const voiced = sum("voiced_frames");
      const old = computeRunInsights({
        score: song,
        part,
        samples,
        phraseScores,
        accuracyPct: voiced ? (sum("in_pocket_frames") * 100) / voiced : 0,
        micEnabled: true,
        previousBestPct: null,
        previousMastery: null,
        context: {
          scaffoldMode: mode,
          tempoScale: tempo,
          isLoop,
          nextSundaySong: next ? { song_slug: next, title: "Title" } : null,
        },
      });
      const mine = rust("grade", samples, part, mode, tempo, isLoop, next);
      const { scores, ...rest } = mine;
      const { isFirstRun, isTruePersonalBest, previousTier, tierUp, nextStep, ...kept } = old;
      const { kind, ...step } = nextStep;
      // The screen adds the next song's title.
      if (kind === "next-song") step.sublabel = undefined;
      same({ ...kept, nextStep: step }, rest, `${song.slug} ${seed}`);
      same(phraseScores, scores, `${song.slug} ${seed} phrases`);
      tiers.add(old.earnedTier);
      tips.add(old.coachTip?.split(" ").at(-1));
      if (seed === 0) {
        const perMin = effectiveScoreUnitsPerMin(song, tempo);
        const late = samples.map((s) => ({ ...s, beat: s.beat + (perMin / 60_000) * 130 }));
        const moved = alignUnreportedLatency(late, song, part, perMin);
        same(
          moved.map((s) => [s.beat, s.midi_target, s.phrase_index, s.ms_since_note_onset]),
          rust("align", late, part, perMin),
          `${song.slug} align`,
        );
      }
    }
  }
  console.log("medals", [...tiers].sort(), "tips", [...tips]);
  expect(tiers.size).toBeGreaterThan(2);
}, 30_000);
