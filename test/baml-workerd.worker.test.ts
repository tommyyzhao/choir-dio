/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { PartName } from "../src/shared/baml.js";
import { bamlWorker } from "../src/shared/baml-worker.js";

describe("BAML workerd WASM runtime (src/gen/baml-web)", () => {
  it("executes BAML WASM validation, recap, and pulse directly in workerd", async () => {
    const score = {
      slug: "workerd-probe",
      title: "Workerd Probe",
      tune_name: "WORKERD",
      composer: "Test",
      key_tonic_pc: 0,
      mode: "major" as const,
      beats_per_measure: 4,
      beat_unit: 4,
      pickup_beats: 0,
      default_bpm: 96,
      total_beats: 4,
      is_strophic: true,
      lyrics_enabled: true,
      phrases: [{ index: 0, start_beat: 0, end_beat: 4, section_name: "Verse", caption: null }],
      parts: {
        Soprano: [
          { start_beat: 0, duration_beat: 4, midi: 72, articulated: true, phrase_index: 0 },
        ],
        Alto: [{ start_beat: 0, duration_beat: 4, midi: 64, articulated: true, phrase_index: 0 }],
        Tenor: [{ start_beat: 0, duration_beat: 4, midi: 60, articulated: true, phrase_index: 0 }],
        Bass: [{ start_beat: 0, duration_beat: 4, midi: 48, articulated: true, phrase_index: 0 }],
      },
      verses: [],
    };

    const report = await bamlWorker.validateSongScore(score);
    expect(report.is_valid).toBe(true);
    expect(report.error_count).toBe(0);

    const parsed = await bamlWorker.parseAndValidateSongScore(JSON.stringify(score));
    expect(parsed.report.is_valid).toBe(true);
    expect(parsed.score.mode).toBe("major");

    const recap = await bamlWorker.computeRecap(
      {
        song_slug: "workerd-probe",
        part: PartName.Tenor,
        mic_enabled: true,
        phrase_scores: [
          {
            phrase_index: 0,
            section_name: "Verse",
            accuracy_pct: 90,
            voiced_frames: 20,
            in_pocket_frames: 18,
            mean_abs_cents: 14,
          },
        ],
        tempo_scale: 1,
      },
      score.phrases,
      80,
    );
    expect(recap.summary_line).toBe("90% (+10% personal best)");
  });

  it("handles Hono Worker HTTP request using BAML WASM", async () => {
    const res = await SELF.fetch("https://choir-dio.test/api/health");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; baml_workerd: boolean; pulse_text: string };
    expect(body.ok).toBe(true);
    expect(body.baml_workerd).toBe(true);
    expect(body.pulse_text).toBe(
      "4 parts rehearsed for Health Check · Soprano 1 · Alto 1 · Tenor 1 · Bass 1",
    );
  });
});
