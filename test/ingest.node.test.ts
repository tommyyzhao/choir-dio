import { expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { faults, readSongs, unchecked } from "../tools/ingest.js";

test("reads songs in the manifest's order, and lets only good, checked ones through", () => {
  const dir = mkdtempSync(join(tmpdir(), "ingest-"));
  cpSync("fixtures", join(dir, "songs"), { recursive: true });
  const listed = (file: string, sortOrder: number, liturgicalRole?: string) => ({
    file: `songs/${file}.json`,
    sortOrder,
    liturgicalRole,
  });
  const manifest = {
    songs: [listed("old-hundredth", 2), listed("o-come-o-come-emmanuel", 1, "Procession")],
  };
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest));

  const songs = readSongs(dir);
  expect(songs.map((s) => [s.score.slug, s.role])).toEqual([
    ["o-come-o-come-emmanuel", "Procession"],
    ["old-hundredth", "Hymn"],
    ["if-ye-love-me", "Hymn"],
  ]);
  expect(faults(songs).errors).toEqual([]);

  // Checked against its page, then edited, or with a difference left open.
  expect(unchecked(dir, songs)).toHaveLength(3);
  const sha = (i: number) =>
    new Bun.CryptoHasher("sha256")
      .update(readFileSync(join(dir, songs[i]?.file ?? "")))
      .digest("hex");
  const report = {
    "o-come-o-come-emmanuel": { sha256: sha(0), open: [] },
    "old-hundredth": { sha256: sha(1), open: ["bar 3"] },
    "if-ye-love-me": { sha256: "before the edit", open: [] },
  };
  writeFileSync(join(dir, "page-check.json"), JSON.stringify(report));
  expect(unchecked(dir, songs)).toEqual([
    "old-hundredth: bar 3",
    "if-ye-love-me: not checked since its last edit",
  ]);

  const [first] = songs;
  const note = first?.score.parts.Tenor[0];
  if (!first || !note) throw new Error("no note");
  note.duration_beat += 1;
  expect(faults([...songs, first]).errors.length).toBeGreaterThan(1);
  expect(faults([{ ...first, score: {} as never }]).errors[0]).toContain("missing field");

  writeFileSync(join(dir, "manifest.json"), JSON.stringify({ songs: [listed("gone", 1)] }));
  expect(() => readSongs(dir)).toThrow("gone.json");
});
