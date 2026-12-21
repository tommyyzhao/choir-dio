export function distribution(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const p = (q: number) => sorted[Math.ceil(q * sorted.length) - 1] ?? null;
  return { count: sorted.length, p50: p(0.5), p95: p(0.95), p99: p(0.99), max: p(1) };
}

export type Point = { ms: number; midi: number | null };
export function firstCorrect(
  points: Point[],
  midi: number,
  start: number,
  end: number,
  required = 1,
) {
  let run = 0;
  for (const point of points) {
    if (point.ms < start) continue;
    if (point.ms >= end) break;
    run = point.midi !== null && Math.abs(point.midi - midi) <= 0.5 ? run + 1 : 0;
    if (run === required) return point.ms - start;
  }
  return null;
}

export function latency(times: (number | null)[]) {
  const hits = times.filter((x): x is number => x !== null);
  return {
    eligible: times.length,
    missed: times.length - hits.length,
    by60ms: hits.filter((x) => x <= 60).length,
    ms: distribution(hits),
  };
}

export function counts() {
  return {
    voiced: 0,
    unvoiced: 0,
    detectedVoiced: 0,
    falseVoice: 0,
    pitch50: 0,
    chroma50: 0,
    octave: 0,
  };
}
export function scoreFrame(c: ReturnType<typeof counts>, refHz: number, hz: number | null) {
  if (refHz <= 0) {
    c.unvoiced++;
    if (hz !== null) c.falseVoice++;
    return;
  }
  c.voiced++;
  if (hz === null) return;
  c.detectedVoiced++;
  const cents = Math.abs(1200 * Math.log2(hz / refHz));
  if (cents <= 50) c.pitch50++;
  const octaves = Math.round(cents / 1200);
  if (Math.abs(cents - 1200 * octaves) <= 50) {
    c.chroma50++;
    if (octaves > 0) c.octave++;
  }
}
export function rates(c: ReturnType<typeof counts>) {
  const ratio = (n: number, d: number) => (d === 0 ? null : n / d);
  return {
    ...c,
    recall: ratio(c.detectedVoiced, c.voiced),
    falseAlarm: ratio(c.falseVoice, c.unvoiced),
    rpa: ratio(c.pitch50, c.voiced),
    rca: ratio(c.chroma50, c.voiced),
    octaveRate: ratio(c.octave, c.voiced),
  };
}
