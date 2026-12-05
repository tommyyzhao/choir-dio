import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { SongScore } from "../src/shared/baml.js";
import { bamlNode } from "../src/shared/baml-node.js";

function loadFixture(name: string): SongScore {
  const raw = readFileSync(resolve(process.cwd(), "fixtures", name), "utf8");
  return JSON.parse(raw) as SongScore;
}

describe("Golden public-domain fixtures", () => {
  it("o-come-o-come-emmanuel passes BAML validation with pickup beats, ties, and 3 strophic verses", async () => {
    const score = loadFixture("o-come-o-come-emmanuel.json");
    const report = await bamlNode.validateSongScore(score);
    expect(report.issues.filter((i) => i.severity === "Error")).toEqual([]);
    expect(report.is_valid).toBe(true);
    expect(report.error_count).toBe(0);
    expect(score.pickup_beats).toBe(1);
    expect(score.is_strophic).toBe(true);
    expect(score.verses).toHaveLength(3);
  });

  it("old-hundredth passes BAML validation with zero errors and 4 strophic verses", async () => {
    const score = loadFixture("old-hundredth.json");
    const report = await bamlNode.validateSongScore(score);
    expect(report.issues.filter((i) => i.severity === "Error")).toEqual([]);
    expect(report.is_valid).toBe(true);
    expect(report.error_count).toBe(0);
    expect(score.is_strophic).toBe(true);
    expect(score.verses).toHaveLength(4);
  });

  it("if-ye-love-me passes BAML validation as a multi-section through-composed anthem", async () => {
    const score = loadFixture("if-ye-love-me.json");
    const report = await bamlNode.validateSongScore(score);
    expect(report.issues.filter((i) => i.severity === "Error")).toEqual([]);
    expect(report.is_valid).toBe(true);
    expect(report.error_count).toBe(0);
    expect(score.is_strophic).toBe(false);
    expect(score.phrases.length).toBeGreaterThanOrEqual(5);
    expect(score.phrases.every((p) => Boolean(p.section_name && p.caption))).toBe(true);
  });

  it("all fixtures roundtrip cleanly through ParseAndValidateSongScore", async () => {
    for (const file of [
      "o-come-o-come-emmanuel.json",
      "old-hundredth.json",
      "if-ye-love-me.json",
    ]) {
      const raw = readFileSync(resolve(process.cwd(), "fixtures", file), "utf8");
      const parsed = await bamlNode.parseAndValidateSongScore(raw);
      expect(parsed.report.is_valid).toBe(true);
    }
  });
});
