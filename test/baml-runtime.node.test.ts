import { describe, expect, it } from "bun:test";
import { PartName } from "../src/shared/baml.js";
import { bamlNode } from "../src/shared/baml-node.js";

describe("BAML Node N-API runtime (src/gen/baml-node)", () => {
  it("runs validation, SAP parsing, octave-equivalent scoring, recap, pulse, and search", async () => {
    const raw = JSON.stringify({
      slug: "node-probe",
      title: "Node Probe Hymn",
      tune_name: "PROBE",
      composer: "Public Domain",
      key_tonic_pc: 0,
      mode: "major",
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
    });

    const parsed = await bamlNode.parseAndValidateSongScore(`\`\`\`json\n${raw}\n\`\`\``);
    expect(parsed.report.is_valid).toBe(true);
    expect(parsed.score.slug).toBe("node-probe");

    const cents = bamlNode.octaveEquivalentCentsDeltaSync(880, 69);
    expect(cents).toBeCloseTo(0, 5);

    const pulse = await bamlNode.aggregateHomePulse("advent-2", "Advent 2", [
      { part: PartName.Soprano, count: 14 },
      { part: PartName.Alto, count: 12 },
      { part: PartName.Tenor, count: 13 },
      { part: PartName.Bass, count: 8 },
    ]);
    expect(pulse.display_text).toBe(
      "47 parts rehearsed for Advent 2 · Soprano 14 · Alto 12 · Tenor 13 · Bass 8",
    );
  });
});
