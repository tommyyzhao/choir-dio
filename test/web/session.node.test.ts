import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PartName, type SongScore } from "../../src/shared/baml.js";
import { scoreTime } from "../../src/web/pitch/clock.js";
import {
  alignUnreportedLatency,
  ClientSession,
  type FetchLike,
  scoreSamplesLocally,
} from "../../src/web/state/session.js";

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(idx: number) {
      return Array.from(map.keys())[idx] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, val: string) {
      map.set(key, val);
    },
  };
}

function loadEmmanuel(): SongScore {
  return JSON.parse(
    readFileSync(resolve(process.cwd(), "fixtures", "o-come-o-come-emmanuel.json"), "utf8"),
  ) as SongScore;
}

describe("ClientSession persistence and offline recap", () => {
  const score = loadEmmanuel();

  it("persists anon_client_id, preferred_part, and personal bests across reloads", async () => {
    const storage = createMemoryStorage();
    const offlineFetch: FetchLike = async () => {
      throw new Error("offline");
    };

    const session1 = new ClientSession({ storage, fetchFn: offlineFetch });
    const anonId = session1.getAnonClientId();
    expect(anonId.length).toBeGreaterThan(5);
    await session1.setPreferredPart(PartName.Tenor);

    const recap = await session1.submitRun(
      {
        song_slug: score.slug,
        part: PartName.Tenor,
        mic_enabled: true,
        accuracy_pct: null,
        phrase_scores: [
          {
            phrase_index: 0,
            section_name: "Verse",
            accuracy_pct: 90,
            voiced_frames: 10,
            in_pocket_frames: 9,
            mean_abs_cents: 12,
          },
          {
            phrase_index: 1,
            section_name: "Verse",
            accuracy_pct: 50,
            voiced_frames: 10,
            in_pocket_frames: 5,
            mean_abs_cents: 45,
          },
        ],
        weakest_phrase_idx: null,
        tempo_scale: 1,
      },
      score.phrases,
      "advent-2",
    );

    expect(recap.accuracy_pct).toBe(70);
    expect(recap.weakest_phrase_idx).toBe(1);
    expect(recap.is_new_personal_best).toBe(false);
    expect(recap.summary_line).toBe("70% · First run");

    // Second instance reading same storage restores anon_client_id, part, and best
    const session2 = new ClientSession({ storage, fetchFn: offlineFetch });
    expect(session2.getAnonClientId()).toBe(anonId);
    expect(session2.getPreferredPart()).toBe(PartName.Tenor);
    expect(session2.getPersonalBest(score.slug, PartName.Tenor)).toBe(70);

    // Mic-off run records Completed silently
    const micOffRecap = await session2.submitRun(
      {
        song_slug: score.slug,
        part: PartName.Tenor,
        mic_enabled: false,
        accuracy_pct: null,
        phrase_scores: [],
        weakest_phrase_idx: null,
        tempo_scale: 0.85,
      },
      score.phrases,
    );
    expect(micOffRecap.summary_line).toBe("Completed");
  });

  it("remembers tempo scale per song (defaulting others to 1.0x) and persists stage viewMode", () => {
    const storage = createMemoryStorage();
    const session = new ClientSession({ storage });

    expect(session.getSongTempoScale("o-come-o-come-emmanuel")).toBe(1);
    expect(session.getSongTempoScale("old-hundredth")).toBe(1);
    expect(session.getPrefs().viewMode).toBe("split");

    session.setSongTempoScale("o-come-o-come-emmanuel", 0.78);
    session.updatePrefs({ viewMode: "sheet" });

    expect(session.getSongTempoScale("o-come-o-come-emmanuel")).toBe(0.78);
    expect(session.getSongTempoScale("old-hundredth")).toBe(1);

    // Reloading a fresh ClientSession from the same storage preserves both
    const reloaded = new ClientSession({ storage });
    expect(reloaded.getSongTempoScale("o-come-o-come-emmanuel")).toBe(0.78);
    expect(reloaded.getSongTempoScale("old-hundredth")).toBe(1);
    expect(reloaded.getPrefs().viewMode).toBe("sheet");

    // Resetting back to 1.0 cleans the per-song override
    reloaded.setSongTempoScale("o-come-o-come-emmanuel", 1);
    expect(reloaded.getSongTempoScale("o-come-o-come-emmanuel")).toBe(1);
    expect(reloaded.getPrefs().tempoBySlug["o-come-o-come-emmanuel"]).toBeUndefined();
  });

  it("recovers unreported Bluetooth delay without inventing hits", () => {
    const unitsPerMin = score.default_bpm;
    const notes = score.parts.Soprano;
    const take = (lateMs: number, semitonesOff: number) => {
      const samples = [];
      for (let beat = 0; beat < score.total_beats; beat += 0.05) {
        const sung = beat - (lateMs * unitsPerMin) / 60_000;
        const at = (b: number) =>
          notes.find((n) => b >= n.start_beat && b < n.start_beat + n.duration_beat);
        const voice = at(sung);
        const target = at(beat);
        if (!voice || !target) continue;
        samples.push({
          beat,
          midi_target: target.midi,
          detected_hz: 440 * 2 ** ((voice.midi + semitonesOff - 69) / 12),
          confidence: 0.9,
          phrase_index: target.phrase_index,
          ms_since_note_onset: ((beat - target.start_beat) * 60_000) / unitsPerMin,
          is_bleed_uncertain: false,
        });
      }
      return samples;
    };
    const accuracy = (samples: Parameters<typeof scoreSamplesLocally>[0]) => {
      const phrases = scoreSamplesLocally(samples, score.phrases);
      const sum = (key: "in_pocket_frames" | "voiced_frames") =>
        phrases.reduce((total, p) => total + p[key], 0);
      return sum("in_pocket_frames") / sum("voiced_frames");
    };
    const align = (samples: ReturnType<typeof take>) =>
      accuracy(alignUnreportedLatency(samples, score, "Soprano", unitsPerMin));
    expect(accuracy(take(210, 0))).toBeLessThan(0.9);
    expect(align(take(210, 0))).toBeGreaterThan(0.97);
    expect(align(take(0, 0))).toBe(1);
    expect(align(take(0, 1))).toBeLessThan(0.4);
  });

  it("uses known route timing once and grades against the target shown live", () => {
    const effectiveBpm = score.default_bpm;
    const delayBeats = (0.14 * effectiveBpm) / 60;
    const notes = score.parts.Soprano.slice(0, 8);
    // Simulate a singer hitting every note dead-on, recorded 140ms late due to phone/Bluetooth I/O.
    const aligned = notes.flatMap((n) => {
      const hz = 440 * 2 ** ((n.midi - 69) / 12);
      const midBeat = n.start_beat + Math.min(0.45, n.duration_beat * 0.55);
      return [
        {
          beat:
            (scoreTime(((midBeat + delayBeats) * 60) / effectiveBpm, 0.095) * effectiveBpm) / 60,
          midi_target: n.midi,
          detected_hz: hz,
          confidence: 0.94,
          phrase_index: n.phrase_index,
          ms_since_note_onset: 220,
          is_bleed_uncertain: false,
        },
      ];
    });

    const first = notes[0];
    if (!first) throw Error("No notes");
    expect(aligned[0]?.beat).toBeCloseTo(
      first.start_beat + Math.min(0.45, first.duration_beat * 0.55),
      6,
    );
    const phraseScores = scoreSamplesLocally(aligned, score.phrases);
    const p0 = phraseScores.find((p) => p.phrase_index === 0);
    expect(p0?.voiced_frames).toBeGreaterThanOrEqual(4);
    expect(p0?.accuracy_pct).toBe(100);
  });
});
