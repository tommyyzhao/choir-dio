import { WorkletPitchTracker } from "../../test/reference/pitch/tracker";
import { kernel, streaming } from "./kernel";
import { distribution, firstCorrect, latency, type Point } from "./metrics";
import { stage } from "./stage";

async function trial({ rate, mic }: { rate: number; mic: boolean }) {
  const audio = new AudioContext({ sampleRate: rate, latencyHint: "interactive" });
  const src = audio.createBufferSource();
  const settings: Record<string, unknown> = {};
  const tracker = new WorkletPitchTracker(
    {},
    {
      getUserMedia: async (constraints) => {
        if (!mic) return new MediaStream();
        const stream = await navigator.mediaDevices.getUserMedia(constraints);
        const s = stream.getAudioTracks()[0]?.getSettings();
        if (s)
          for (const key of [
            "sampleRate",
            "channelCount",
            "echoCancellation",
            "autoGainControl",
            "noiseSuppression",
          ] as const)
            settings[key] = s[key] ?? null;
        return stream;
      },
    },
  );
  let raf = 0;
  try {
    await audio.resume();
    const sr = audio.sampleRate;
    const phrase = [60, 64, 67, 62, 65, 60, 64, 69, 65, 62, 67, 60];
    const step = mic ? 0.52 : 0.2737;
    const notes = (mic ? [64, 69, 72] : [...phrase, ...phrase]).map((midi, i) => ({
      midi,
      sample: Math.round(i * sr * step),
    }));
    const buffer = audio.createBuffer(1, Math.round(sr * step * notes.length), sr);
    const data = buffer.getChannelData(0);
    let phase = 0;
    for (const [i, note] of notes.entries()) {
      const end = notes[i + 1]?.sample ?? data.length;
      for (let j = note.sample; j < end; j++) {
        phase += (2 * Math.PI * 440 * 2 ** ((note.midi - 69) / 12)) / sr;
        const fade = mic
          ? Math.min(1, (j - note.sample) / (sr * 0.01), (end - j) / (sr * 0.01))
          : 1;
        data[j] =
          fade *
          (mic ? 0.21 : 0.085) *
          (Math.sin(phase) +
            0.47 * Math.sin(phase * 2) +
            0.23 * Math.sin(phase * 3) +
            0.15 * Math.sin(phase * 4));
      }
    }
    src.buffer = buffer;
    if (mic) src.connect(audio.destination);
    else audio.createMediaStreamSource = () => src as unknown as MediaStreamAudioSourceNode;
    const { renderer, draw } = stage(() =>
      document.body.appendChild(document.createElement("canvas")),
    );
    await tracker.start(audio);
    if (tracker.usesDedicatedContext) throw Error("Separate capture clock, invalid trial");
    const start = Math.ceil((audio.currentTime + 0.35) * sr) / sr;
    const at = () => 1000 * (audio.currentTime - start);
    const frames: Point[] = [],
      draws: (Point & { received: number })[] = [],
      costs: number[] = [],
      intervals: number[] = [];
    tracker.onFrame((f) => {
      frames.push({ ms: at(), midi: f.midiFloat });
      renderer.pushPitchFrame(
        { ...f, beat: 4 + f.timestampSec * 1.5 },
        true,
        performance.now() / 1000,
      );
    });
    let previous = 0;
    function tick() {
      const now = performance.now();
      const { midi } = draw(now / 1000, true, 4 + audio.currentTime * 1.5);
      const ms = at();
      if (ms >= 0 && previous) {
        intervals.push(now - previous);
        costs.push(performance.now() - now);
      }
      previous = now;
      draws.push({ ms, midi, received: frames.length });
      raf = requestAnimationFrame(tick);
    }
    tick();
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(Error("Audio timeout")), 15000);
      src.onended = () => {
        clearTimeout(timer);
        resolve();
      };
      src.start(start);
    });
    const d = tracker.getDiagnostics();
    if (!d.workletFramesReceived || d.usingAnalyserFallback) throw Error("No active worklet");
    const timings = notes.map(({ midi, sample }, i) => {
      const onset = (1000 * sample) / sr,
        end = (1000 * (notes[i + 1]?.sample ?? data.length)) / sr;
      // Preserve callback order when delivery and drawing share a quantized clock value.
      const confirmedDraw = draws.find((p) => {
        if (
          p.ms < onset ||
          p.ms >= end ||
          p.midi === null ||
          Math.abs(p.midi - midi) > 0.5 ||
          p.received < 3
        )
          return false;
        return frames
          .slice(p.received - 3, p.received)
          .every((f) => f.ms >= onset && f.midi !== null && Math.abs(f.midi - midi) <= 0.5);
      });
      return {
        confirmedDrawMs: confirmedDraw ? confirmedDraw.ms - onset : null,
        frameMs: firstCorrect(frames, midi, onset, end),
        confirmedMs: firstCorrect(frames, midi, onset, end, 3),
        drawMs: firstCorrect(draws, midi, onset, end),
        secondDrawMs: firstCorrect(draws, midi, onset, end, 2),
      };
    });
    const stamp = audio.getOutputTimestamp?.();
    const rafMs = distribution(intervals),
      renderMs = distribution(costs);
    return {
      mic,
      sr,
      settings,
      simd: d.usingSimd,
      baseLatency: audio.baseLatency,
      outputLatency: audio.outputLatency,
      timestampAvailable: !!stamp?.performanceTime,
      frame: latency(timings.map((t) => t.frameMs)),
      confirmed: latency(timings.map((t) => t.confirmedMs)),
      draw: latency(timings.map((t) => t.drawMs)),
      confirmedDraw: latency(timings.map((t) => t.confirmedDrawMs)),
      secondDraw: latency(timings.map((t) => t.secondDrawMs)),
      rafMs,
      renderMs,
      budget60Hz: {
        rafP95ms: 20,
        rafP99ms: 25,
        renderP95ms: 4,
        pass:
          (rafMs.p95 ?? Infinity) <= 20 &&
          (rafMs.p99 ?? Infinity) <= 25 &&
          (renderMs.p95 ?? Infinity) <= 4,
      },
      rafOver25ms: intervals.filter((n) => n > 25).length,
      timings,
    };
  } finally {
    cancelAnimationFrame(raf);
    await tracker.stop();
    await audio.close();
  }
}
declare global {
  interface Window {
    kernel: (
      rate: number,
    ) => Promise<ReturnType<typeof kernel> & { streaming: Awaited<ReturnType<typeof streaming>> }>;
    trial: typeof trial;
    done: ReturnType<typeof trial>;
  }
}
window.trial = trial;
window.kernel = async (rate: number) => ({ ...kernel(rate), streaming: await streaming(rate) });
