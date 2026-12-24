import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { hzToMidiFloat } from "../../test/reference/pitch/contracts";
import { counts, firstCorrect, latency, type Point, rates, scoreFrame } from "./metrics";
import { initializeReplayClock, replay } from "./replay";

function csv(path: string, columns: number) {
  return readFileSync(path, "utf8")
    .trim()
    .split(/\r?\n/)
    .map((line) => {
      const cells = line.split(",").map(Number);
      if (cells.length !== columns || cells.some((x) => !Number.isFinite(x)))
        throw Error(`Bad annotation ${path}`);
      return cells as [number, number, number];
    });
}

// Queries are monotone within a clock. Both corpora use 256/44100 seconds
// between labels. Keep separate cursors because delivery trails the window center.
export function referenceAt(refs: [number, number, ...number[]][]) {
  let cursor = 0;
  return (t: number) => {
    while (
      cursor + 1 < refs.length &&
      Math.abs((refs[cursor + 1]?.[0] ?? 0) - t) < Math.abs((refs[cursor]?.[0] ?? 0) - t)
    )
      cursor++;
    const sample = refs[cursor];
    return sample && Math.abs(sample[0] - t) <= 128 / 44100 + 1e-8 ? sample[1] : null;
  };
}

export function corpus(root: string, sr: number, kind: "solo" | "quartet") {
  const directory = join(root, "dagstuhl");
  const clips =
    kind === "solo"
      ? Array.from({ length: 40 }, (_, i) => `vocadito_${i + 1}`)
      : readdirSync(directory)
          .filter((n) => n.endsWith("_DYN.wav"))
          .sort()
          .map((n) => n.slice(0, -8));
  if (kind === "quartet" && clips.length !== 8) throw Error("Expected 8 Dagstuhl tracks");
  const total = { raw: counts(), post: counts(), available: counts() };
  const noteTimes = { A1: [] as (number | null)[], A2: [] as (number | null)[] };
  const rows = clips.map((name) => {
    if (import.meta.main) console.error(`${sr} Hz · ${name}`);
    const wav =
      kind === "solo" ? join(root, "Audio", `${name}.wav`) : join(directory, `${name}_DYN.wav`);
    const buf = execFileSync(
      "ffmpeg",
      ["-v", "error", "-i", wav, "-ac", "1", "-ar", String(sr), "-f", "f32le", "-"],
      { maxBuffer: 64 * 1024 * 1024 },
    );
    const pcm = new Float32Array(buf.buffer, buf.byteOffset, buf.length / 4);
    const refs = csv(
      kind === "solo"
        ? join(root, "Annotations/F0", `${name}_f0.csv`)
        : join(directory, `${name}_LRX.csv`),
      2,
    );
    const row = { raw: counts(), post: counts(), available: counts() };
    const points: Point[] = [];
    const atCenter = referenceAt(refs);
    const atDelivery = referenceAt(refs);
    replay(pcm, sr, ({ center, delivered, raw, frame, last }) => {
      const y = atCenter(center);
      if (y !== null) {
        scoreFrame(row.raw, y, raw);
        scoreFrame(row.post, y, frame.detectedHz);
      }
      if (last) {
        const now = atDelivery(delivered);
        if (now !== null) scoreFrame(row.available, now, frame.detectedHz);
        points.push({ ms: delivered * 1000, midi: frame.midiFloat });
      }
    });
    for (const key of ["raw", "post", "available"] as const) {
      if (!row[key].voiced) throw Error(`No matched voiced references ${name}`);
      for (const field of Object.keys(row[key]) as (keyof ReturnType<typeof counts>)[])
        total[key][field] += row[key][field];
    }
    if (kind === "solo")
      for (const id of ["A1", "A2"] as const) {
        const notes = csv(join(root, "Annotations/Notes", `${name}_notes${id}.csv`), 3);
        for (const [i, [start, hz, duration]] of notes.entries()) {
          const prev = notes[i - 1];
          if (
            duration < 0.15 ||
            (prev &&
              start - prev[0] - prev[2] < 0.1 &&
              Math.abs(1200 * Math.log2(prev[1] / hz)) < 150)
          )
            continue;
          noteTimes[id].push(
            firstCorrect(points, hzToMidiFloat(hz), start * 1000, (start + 0.15) * 1000, 3),
          );
        }
      }
    return {
      name,
      seconds: pcm.length / sr,
      raw: rates(row.raw),
      post: rates(row.post),
      available: rates(row.available),
    };
  });
  return {
    sr,
    kind,
    raw: rates(total.raw),
    post: rates(total.post),
    available: rates(total.available),
    notes: kind === "solo" ? { A1: latency(noteTimes.A1), A2: latency(noteTimes.A2) } : undefined,
    rows,
  };
}
if (import.meta.main) {
  initializeReplayClock();
  const root = process.argv[2];
  if (!root) throw Error("Pass the corpus root");
  console.log(
    JSON.stringify(
      [44100, 48000].flatMap((sr) => [corpus(root, sr, "quartet"), corpus(root, sr, "solo")]),
      null,
      2,
    ),
  );
}
