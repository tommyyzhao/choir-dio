import { hzToMidiFloat } from "../../src/shared/player-contracts";
import { counts, distribution, firstCorrect, type Point, rates, scoreFrame } from "./metrics";
import { initializeReplayClock, noiseSet, replay, visibility } from "./replay";

export function tone(sr: number, hz: number, seconds: number, gain: number, vibrato = false) {
  const pcm = new Float32Array(sr * seconds);
  let phase = 0;
  for (let i = 0; i < pcm.length; i++) {
    const cents = vibrato ? 45 * Math.sin((2 * Math.PI * 5.5 * i) / sr) : 0;
    phase += (2 * Math.PI * hz * 2 ** (cents / 1200)) / sr;
    pcm[i] =
      gain *
      (Math.sin(phase) +
        0.47 * Math.sin(2 * phase) +
        0.23 * Math.sin(3 * phase) +
        0.15 * Math.sin(4 * phase));
  }
  return pcm;
}
function hold(sr: number, hz: number, gain: number, vibrato: boolean, fan?: Float32Array) {
  const pcm = new Float32Array(sr * 5);
  const signal = tone(sr, hz, 4, gain, vibrato);
  pcm.set(signal, sr / 2);
  if (fan) for (let i = 0; i < pcm.length; i++) pcm[i] = (pcm[i] as number) + (fan[i] as number);
  const summary = counts(),
    errors: number[] = [],
    jumps: number[] = [],
    points: Point[] = [];
  let previous: number | null = null;
  const target = hzToMidiFloat(hz);
  replay(pcm, sr, ({ frame, last, delivered }) => {
    if (!last) return;
    points.push({ ms: 1000 * delivered, midi: frame.midiFloat });
    if (delivered < 0.7 || delivered >= 4.5) return;
    scoreFrame(summary, hz, frame.detectedHz);
    if (frame.midiFloat !== null) {
      errors.push(Math.abs(frame.midiFloat - target) * 100);
      if (previous !== null) jumps.push(Math.abs(frame.midiFloat - previous) * 100);
    }
    previous = frame.midiFloat;
  });
  const release = points.find((p) => p.ms >= 4500 && p.midi === null);
  return {
    hz,
    gain,
    vibrato,
    fan: !!fan,
    stats: rates(summary),
    centerErrorCents: distribution(errors),
    jumpCents: distribution(jumps),
    confirmedMs: firstCorrect(points, target, 500, 1000, 3),
    firstUnvoicedMs: release ? release.ms - 4500 : null,
  };
}
if (import.meta.main) {
  initializeReplayClock();
  const runs = [44100, 48000].map((sr) => {
    const noise = noiseSet(sr);
    const fan = noise.find((n) => n.kind === "fan");
    if (!fan) throw Error("Missing fan stimulus");
    return {
      sr,
      noise: noise.map(({ kind, pcm }) => ({
        kind,
        seconds: pcm.length / sr,
        ...visibility(pcm, sr),
      })),
      holds: [
        ...[55, 82.41, 130.81, 220, 440, 880].map((hz) => hold(sr, hz, 0.085, false)),
        hold(sr, 220, 0.008, false),
        hold(sr, 220, 0.085, true),
        hold(sr, 220, 0.048, false, fan.pcm),
      ],
      bunProcessMs: replay(tone(sr, 220, 30, 0.085, true), sr, () => {}, true),
    };
  });
  console.log(JSON.stringify(runs, null, 2));
}
