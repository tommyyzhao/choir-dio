import { afterEach, describe, expect, it } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { SongScore } from "../../src/shared/baml.js";
import { verifySongs } from "../../tools/choir-ingest/verify.js";

const FIXTURES_DIR = resolve(process.cwd(), "fixtures");

async function loadFixture(name: string): Promise<SongScore> {
  const raw = await readFile(join(FIXTURES_DIR, name), "utf8");
  return JSON.parse(raw) as SongScore;
}

describe("choir-ingest verify", () => {
  const tempDirs: string[] = [];

  async function makeTempDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "choir-ingest-verify-"));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        await rm(dir, { recursive: true, force: true });
      }
    }
  });

  it("passes all 3 golden fixtures individually and as a directory", async () => {
    for (const file of [
      "o-come-o-come-emmanuel.json",
      "old-hundredth.json",
      "if-ye-love-me.json",
    ]) {
      const res = await verifySongs({ targetPath: join(FIXTURES_DIR, file) });
      expect(res.exitCode).toBe(0);
      expect(res.errorCount).toBe(0);
      expect(res.validFiles).toBe(1);
    }

    const dirRes = await verifySongs({ targetPath: FIXTURES_DIR });
    expect(dirRes.exitCode).toBe(0);
    expect(dirRes.totalFiles).toBe(3);
    expect(dirRes.validFiles).toBe(3);
    expect(dirRes.errorCount).toBe(0);
  });

  it("supports raw markdown-fenced JSON through BAML SAP", async () => {
    const dir = await makeTempDir();
    const score = await loadFixture("old-hundredth.json");
    const rawFile = join(dir, "fenced-old-hundredth.txt");
    await writeFile(
      rawFile,
      `Here is the transcribed score:\n\`\`\`json\n${JSON.stringify(score)}\n\`\`\`\n`,
      "utf8",
    );

    const res = await verifySongs({ targetPath: rawFile });
    expect(res.exitCode).toBe(0);
    expect(res.errorCount).toBe(0);
    expect(res.files[0]?.slug).toBe("old-hundredth");
  });

  it("catches bad measure beat sum and prints measure_number, part, beat, code, message + fix hints", async () => {
    const dir = await makeTempDir();
    const score = await loadFixture("old-hundredth.json");
    const sopranoNote = score.parts.Soprano[0];
    if (!sopranoNote) throw new Error("Missing fixture note");
    sopranoNote.duration_beat = 1.5;

    const file = join(dir, "bad-measure.json");
    await writeFile(file, JSON.stringify(score, null, 2), "utf8");

    const res = await verifySongs({ targetPath: file, fixHints: true });
    expect(res.exitCode).toBe(1);
    expect(res.errorCount).toBeGreaterThan(0);
    expect(res.files[0]?.report.issues.some((i) => i.code === "MEASURE_BEAT_SUM_MISMATCH")).toBe(
      true,
    );
    expect(res.summaryText).toContain("measure_number=1");
    expect(res.summaryText).toContain("part=Soprano");
    expect(res.summaryText).toContain("beat=0");
    expect(res.summaryText).toContain("code=MEASURE_BEAT_SUM_MISMATCH");
    expect(res.summaryText).toContain("fix_hint:");
    expect(res.summaryText).toContain("RepairHymnScore");
  });

  it("catches out-of-range tenor pitch", async () => {
    const dir = await makeTempDir();
    const score = await loadFixture("old-hundredth.json");
    const tenorNote = score.parts.Tenor[0];
    if (!tenorNote) throw new Error("Missing tenor note");
    tenorNote.midi = 90;

    const file = join(dir, "bad-tenor.json");
    await writeFile(file, JSON.stringify(score, null, 2), "utf8");

    const res = await verifySongs({ targetPath: file });
    expect(res.exitCode).toBe(1);
    expect(
      res.files[0]?.report.issues.some(
        (i) => i.code === "VOICE_RANGE_EXTREME" && i.part === "Tenor",
      ),
    ).toBe(true);
  });

  it("catches broken pickup alignment", async () => {
    const dir = await makeTempDir();
    const score = await loadFixture("o-come-o-come-emmanuel.json");
    score.pickup_beats = 1.5;
    score.total_beats = 70;

    const file = join(dir, "broken-pickup.json");
    await writeFile(file, JSON.stringify(score, null, 2), "utf8");

    const res = await verifySongs({ targetPath: file });
    expect(res.exitCode).toBe(1);
    expect(res.files[0]?.report.issues.some((i) => i.code === "PICKUP_ALIGNMENT")).toBe(true);
  });

  it("catches mismatched/orphan syllable alignments", async () => {
    const dir = await makeTempDir();
    const score = await loadFixture("old-hundredth.json");
    const firstSyllable = score.verses[0]?.syllables[0];
    if (!firstSyllable) throw new Error("Missing syllable");
    firstSyllable.start_beat = 0.25;

    const file = join(dir, "bad-syllable.json");
    await writeFile(file, JSON.stringify(score, null, 2), "utf8");

    const res = await verifySongs({ targetPath: file });
    expect(res.exitCode).toBe(1);
    expect(res.files[0]?.report.issues.some((i) => i.code === "ORPHAN_SYLLABLE")).toBe(true);
  });

  it("catches bad SAP input cleanly without crashing", async () => {
    const dir = await makeTempDir();
    const file = join(dir, "corrupt.txt");
    await writeFile(file, "not a valid choir score at all {{{", "utf8");

    const res = await verifySongs({ targetPath: file, fixHints: true });
    expect(res.exitCode).toBe(1);
    expect(res.files[0]?.parseFailed).toBe(true);
    expect(res.files[0]?.report.issues[0]?.code).toBe("SAP_PARSE_ERROR");
    expect(res.summaryText).toContain("baml_src/schema.baml");
  });
});
