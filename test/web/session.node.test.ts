import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PartName, type SongScore } from "../../src/shared/baml.js";
import {
  alignRecordedSamplesForScoring,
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

describe("ClientSession persistence, offline recap, and account claim", () => {
  const score = loadEmmanuel();

  it("persists anon_client_id, preferred_part, and anonymous runs across reloads", async () => {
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

    // Second instance reading same storage restores anon_client_id, part, best, and pending anon runs
    const session2 = new ClientSession({ storage, fetchFn: offlineFetch });
    expect(session2.getAnonClientId()).toBe(anonId);
    expect(session2.getPreferredPart()).toBe(PartName.Tenor);
    expect(session2.getPersonalBest(score.slug, PartName.Tenor)).toBe(70);
    expect(session2.getSnapshot().anonRunsCount).toBe(1);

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
    expect(session2.getSnapshot().anonRunsCount).toBe(2);
  });

  it("verifies Email OTP and claims anonymous runs cleanly into account history", async () => {
    const storage = createMemoryStorage();
    const calls: { url: string; method: string; body?: unknown }[] = [];
    let authenticated = false;

    const mockFetch: FetchLike = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ url, method, body });

      if (url === "/api/runs" && method === "POST") {
        return new Response(
          JSON.stringify({
            run_id: 1,
            completed_at: "2026-12-04T12:00:00Z",
            recap: {
              song_slug: score.slug,
              part: PartName.Bass,
              mic_enabled: true,
              accuracy_pct: 82,
              previous_best_pct: null,
              personal_best_delta: null,
              is_new_personal_best: true,
              phrase_scores: [],
              weakest_phrase_idx: 2,
              weakest_phrase_label: "Verse (Phrase 3)",
              total_voiced_frames: 20,
              summary_line: "82% (First recorded run)",
            },
          }),
          { status: 201 },
        );
      }

      if (url === "/api/auth/email/start") {
        return new Response(JSON.stringify({ ok: true, expires_in_sec: 600, dev_code: "424242" }), {
          status: 200,
        });
      }

      if (url === "/api/auth/email/verify") {
        authenticated = true;
        return new Response(
          JSON.stringify({
            ok: true,
            user: { id: 7, email: "singer@parish.org", display_name: null, preferred_part: "Bass" },
            claimed_count: 1,
          }),
          { status: 200 },
        );
      }

      if (url === "/api/me/claim") {
        return new Response(
          JSON.stringify({
            ok: true,
            claimed_count: 1,
            imported_count: 1,
            user: { id: 7, email: "singer@parish.org", display_name: null, preferred_part: "Bass" },
          }),
          { status: 200 },
        );
      }

      if (url === "/api/me") {
        return new Response(
          JSON.stringify({
            authenticated,
            user: authenticated
              ? { id: 7, email: "singer@parish.org", display_name: null, preferred_part: "Bass" }
              : null,
            runs: authenticated
              ? [
                  {
                    id: 1,
                    song_slug: score.slug,
                    part: PartName.Bass,
                    mic_enabled: true,
                    accuracy_pct: 82,
                    weakest_phrase_idx: 2,
                    tempo_scale: 1,
                    completed_at: "2026-12-04T12:00:00Z",
                  },
                ]
              : [],
            personal_bests: authenticated
              ? [{ song_slug: score.slug, part: PartName.Bass, best_accuracy_pct: 82 }]
              : [],
          }),
          { status: 200 },
        );
      }

      if (url === "/api/auth/logout") {
        authenticated = false;
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }

      return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
    };

    const session = new ClientSession({ storage, fetchFn: mockFetch });
    await session.setPreferredPart(PartName.Bass);
    await session.submitRun(
      {
        song_slug: score.slug,
        part: PartName.Bass,
        mic_enabled: true,
        accuracy_pct: 82,
        phrase_scores: [],
        weakest_phrase_idx: 2,
        tempo_scale: 1,
      },
      score.phrases,
    );
    expect(session.getSnapshot().anonRunsCount).toBe(1);

    const otpStart = await session.startEmailOtp("singer@parish.org");
    expect(otpStart.dev_code).toBe("424242");

    await session.verifyEmailOtp("singer@parish.org", "424242");
    const snap = session.getSnapshot();
    expect(snap.authenticated).toBe(true);
    expect(snap.anonRunsCount).toBe(0);
    expect(snap.historyRuns).toHaveLength(1);
    expect(calls.some((c) => c.url === "/api/me/claim")).toBe(true);

    await session.logout();
    expect(session.getSnapshot().authenticated).toBe(false);
    expect(session.getPreferredPart()).toBe(PartName.Bass);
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

  it("alignRecordedSamplesForScoring silently compensates 140ms hardware latency on real runs", () => {
    const effectiveBpm = score.default_bpm;
    const delayBeats = (0.14 * effectiveBpm) / 60;
    const notes = score.parts.Soprano.slice(0, 8);
    // Simulate a singer hitting every note dead-on, recorded 140ms late due to phone/Bluetooth I/O.
    const delayedSamples = notes.flatMap((n) => {
      const hz = 440 * 2 ** ((n.midi - 69) / 12);
      const midBeat = n.start_beat + Math.min(0.45, n.duration_beat * 0.55);
      return [
        {
          beat: midBeat + delayBeats,
          midi_target: n.midi,
          detected_hz: hz,
          confidence: 0.94,
          phrase_index: n.phrase_index,
          ms_since_note_onset: 220,
          is_bleed_uncertain: false,
        },
      ];
    });

    const aligned = alignRecordedSamplesForScoring(
      delayedSamples,
      score,
      PartName.Soprano,
      effectiveBpm,
    );
    const phraseScores = scoreSamplesLocally(aligned, score.phrases);
    const p0 = phraseScores.find((p) => p.phrase_index === 0);
    expect(p0?.voiced_frames).toBeGreaterThanOrEqual(4);
    expect(p0?.accuracy_pct).toBe(100);
  });
});
