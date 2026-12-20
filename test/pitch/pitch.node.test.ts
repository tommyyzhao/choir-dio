import { describe, expect, it, vi } from "bun:test";
import { bamlNode } from "../../src/shared/baml-node.js";
import { type AccompanimentReference, midiToHz } from "../../src/shared/player-contracts.js";
import { WorkletPitchTracker } from "../../src/web/pitch/tracker.js";
import {
  isSpeakerBleedUncertain,
  PitchFrameProcessor,
  VibratoCenterSmoother,
  YinDetector,
} from "../../src/web/pitch/yin.js";
import { YinWorkletProcessor } from "../../src/web/pitch/yin-worklet.js";

function makeVocalSignal(params: {
  hz: number;
  sampleRate: number;
  length: number;
  amplitude?: number;
  dcOffset?: number;
}): Float32Array {
  const { hz, sampleRate, length, amplitude = 0.25, dcOffset = 0 } = params;
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const t = i / sampleRate;
    // Harmonic-rich vocal spectrum (fundamental + 2nd + 3rd harmonics) + optional DC bias
    const wave =
      0.65 * Math.sin(2 * Math.PI * hz * t) +
      0.25 * Math.sin(2 * Math.PI * 2 * hz * t + 0.3) +
      0.1 * Math.sin(2 * Math.PI * 3 * hz * t + 0.7);
    out[i] = dcOffset + amplitude * wave;
  }
  return out;
}

function makeNoiseSignal(length: number, amplitude = 0.12): Float32Array {
  const out = new Float32Array(length);
  let state = 123456789;
  for (let i = 0; i < length; i++) {
    state = (1664525 * state + 1013904223) >>> 0;
    out[i] = ((state / 4_294_967_296) * 2 - 1) * amplitude;
  }
  return out;
}

function centsBetween(aHz: number, bHz: number): number {
  return 1200 * Math.log2(aHz / bHz);
}

describe("YinDetector and DSP pipeline", () => {
  it("accurately detects vocal pitches from Bass C2 to Soprano G5 at 44.1kHz and 48kHz", () => {
    const detector = new YinDetector({ windowSamples: 2048 });
    const testMidis = [
      36, // C2 (65.41 Hz)
      43, // G2
      50, // D3
      57, // A3
      60, // C4
      67, // G4
      69, // A4
      76, // E5
      79, // G5 (783.99 Hz)
    ];

    for (const sampleRate of [44_100, 48_000]) {
      for (const midi of testMidis) {
        const expectedHz = midiToHz(midi);
        const frame = makeVocalSignal({
          hz: expectedHz,
          sampleRate,
          length: 2048,
          amplitude: 0.25,
          dcOffset: 0.02,
        });
        const res = detector.detect(frame, sampleRate);
        expect(res.hz).not.toBeNull();
        expect(res.confidence).toBeGreaterThan(0.85);
        const errorCents = Math.abs(centsBetween(res.hz ?? 0, expectedHz));
        expect(errorCents).toBeLessThan(6);
      }
    }
  });

  it("rejects silence, DC-only signal, and unvoiced consonant noise", () => {
    const detector = new YinDetector({ windowSamples: 2048, rmsGate: 0.008, confidenceGate: 0.5 });

    const silence = new Float32Array(2048);
    expect(detector.detect(silence, 48_000).hz).toBeNull();

    const dcOnly = new Float32Array(2048).fill(0.15);
    const dcRes = detector.detect(dcOnly, 48_000);
    expect(dcRes.rms).toBeLessThan(1e-6);
    expect(dcRes.hz).toBeNull();

    const unvoicedSibilant = makeNoiseSignal(2048, 0.15);
    const noiseRes = detector.detect(unvoicedSibilant, 48_000);
    expect(noiseRes.hz).toBeNull();
    expect(noiseRes.confidence).toBeLessThan(0.5);
  });

  it("smooths 5.5 Hz ±55¢ vocal vibrato to center pitch within choral pocket", () => {
    const smoother = new VibratoCenterSmoother(90);
    const baseHz = 440;
    const smoothedCents: number[] = [];

    for (let step = 0; step < 40; step++) {
      const t = step * 0.015; // ~15ms hops over 600ms
      const vibratoCents = 55 * Math.sin(2 * Math.PI * 5.5 * t);
      const rawHz = baseHz * 2 ** (vibratoCents / 1200);
      const outHz = smoother.push(rawHz, t);
      expect(outHz).not.toBeNull();
      if (step >= 10 && outHz !== null) {
        smoothedCents.push(Math.abs(centsBetween(outHz, baseHz)));
      }
    }

    const maxExcursion = Math.max(...smoothedCents);
    expect(maxExcursion).toBeLessThan(35);
  });

  it("scores octave equivalence with 0¢ error across octaves and flags 100ms onset grace", () => {
    const processor = new PitchFrameProcessor({ voicedRunHops: 1 }); // single-frame zone checks
    const refGrace: AccompanimentReference = {
      activeMidis: [69],
      accompanimentGain: 0,
      myPartMidi: 69, // A4
      phraseIndex: 0,
      msSinceNoteOnset: 45,
    };

    const lowOctaveFrame = processor.process({
      detection: { hz: 220, confidence: 0.96, rms: 0.15 }, // A3 vs target A4
      timestampSec: 0.05,
      beat: 0.1,
      ref: refGrace,
      usingLoopbackAec: false,
    });
    expect(lowOctaveFrame.centsDelta).toBeCloseTo(0, 5);
    expect(lowOctaveFrame.zone).toBe("in-pocket");
    expect(lowOctaveFrame.isOnsetGrace).toBe(true);

    const highOctaveFrame = processor.process({
      detection: { hz: 880, confidence: 0.96, rms: 0.15 }, // A5 vs target A4
      timestampSec: 0.15,
      beat: 0.25,
      ref: { ...refGrace, msSinceNoteOnset: 150 },
      usingLoopbackAec: false,
    });
    expect(highOctaveFrame.centsDelta).toBeCloseTo(0, 5);
    expect(highOctaveFrame.zone).toBe("in-pocket");
    expect(highOctaveFrame.isOnsetGrace).toBe(false);

    // Drift (50 cents) and off-pitch (95 cents)
    const driftProc = new PitchFrameProcessor({ voicedRunHops: 1 });
    const driftHz = 440 * 2 ** (52 / 1200);
    const driftFrame = driftProc.process({
      detection: { hz: driftHz, confidence: 0.92, rms: 0.14 },
      timestampSec: 0.2,
      beat: 1.0,
      ref: { ...refGrace, msSinceNoteOnset: 200 },
      usingLoopbackAec: false,
    });
    expect(driftFrame.zone).toBe("drift");

    const offProc = new PitchFrameProcessor({ voicedRunHops: 1 });
    const offHz = 440 * 2 ** (-95 / 1200);
    const offFrame = offProc.process({
      detection: { hz: offHz, confidence: 0.92, rms: 0.14 },
      timestampSec: 0.2,
      beat: 1.0,
      ref: { ...refGrace, msSinceNoteOnset: 200 },
      usingLoopbackAec: false,
    });
    expect(offFrame.zone).toBe("off-pitch");
  });

  it("gates speaker bleed as uncertain while passing dominant singing and acapella mode", () => {
    // 1. Acapella (Off): soft singing is NEVER treated as speaker bleed.
    expect(
      isSpeakerBleedUncertain({
        detectedHz: 440,
        rms: 0.02,
        ref: {
          activeMidis: [],
          accompanimentGain: 0,
          myPartMidi: 69,
          phraseIndex: 0,
          msSinceNoteOnset: 250,
        },
        usingLoopbackAec: false,
      }),
    ).toBe(false);

    // 2. Solo loud speaker playback + quiet bleed pickup -> uncertain bleed.
    expect(
      isSpeakerBleedUncertain({
        detectedHz: 440,
        rms: 0.025,
        ref: {
          activeMidis: [69],
          accompanimentGain: 1.0,
          myPartMidi: 69,
          phraseIndex: 0,
          msSinceNoteOnset: 250,
        },
        usingLoopbackAec: false,
      }),
    ).toBe(true);

    // 3. Solo speaker playback + dominant close-mic vocal -> NOT bleed.
    expect(
      isSpeakerBleedUncertain({
        detectedHz: 440,
        rms: 0.14,
        ref: {
          activeMidis: [69],
          accompanimentGain: 1.0,
          myPartMidi: 69,
          phraseIndex: 0,
          msSinceNoteOnset: 250,
        },
        usingLoopbackAec: false,
      }),
    ).toBe(false);

    // 3b. Quiet singing (rms 0.04) with speaker playback passes cleanly (not falsely flagged as bleed).
    expect(
      isSpeakerBleedUncertain({
        detectedHz: 440,
        rms: 0.04,
        ref: {
          activeMidis: [69],
          accompanimentGain: 1.0,
          myPartMidi: 69,
          phraseIndex: 0,
          msSinceNoteOnset: 250,
        },
        usingLoopbackAec: false,
      }),
    ).toBe(false);

    // 4. Harmony voice lock (mic locks onto Soprano G4 while singer's part is Alto C4) -> bleed.
    expect(
      isSpeakerBleedUncertain({
        detectedHz: midiToHz(67),
        rms: 0.035,
        ref: {
          activeMidis: [60, 67],
          accompanimentGain: 0.65,
          myPartMidi: 60,
          phraseIndex: 0,
          msSinceNoteOnset: 250,
        },
        usingLoopbackAec: false,
      }),
    ).toBe(true);
  });
});

describe("YinWorkletProcessor and WorkletPitchTracker", () => {
  it("YinWorkletProcessor buffers 128-sample Web Audio quanta and emits pitched detections", () => {
    const processor = new YinWorkletProcessor({
      processorOptions: { windowSamples: 2048, hopSize: 512 },
    });
    const messages: Array<{ hz: number | null; confidence: number; rms: number; ts: number }> = [];
    let posts = 0;
    // Batched: [hz|NaN, confidence, rms, timestampSec] * WORKLET_BATCH_HOPS per post.
    processor.port.postMessage = (msg: Float64Array) => {
      posts += 1;
      for (let i = 0; i < msg.length; i += 4) {
        const hz = msg[i] as number;
        messages.push({
          hz: Number.isNaN(hz) ? null : hz,
          confidence: msg[i + 1] as number,
          rms: msg[i + 2] as number,
          ts: msg[i + 3] as number,
        });
      }
    };

    const signal = makeVocalSignal({
      hz: 440,
      sampleRate: 48_000,
      length: 4096,
      amplitude: 0.25,
    });
    for (let offset = 0; offset < signal.length; offset += 128) {
      const quantum = signal.subarray(offset, offset + 128);
      const keepAlive = processor.process([[quantum]], [], {});
      expect(keepAlive).toBe(true);
    }

    expect(messages.length).toBeGreaterThanOrEqual(4);
    expect(posts).toBe(messages.length / 2);
    for (let i = 1; i < messages.length; i++) {
      expect(messages[i]?.ts).toBeGreaterThan(messages[i - 1]?.ts ?? 0); // per-reading timestamps
    }
    for (const msg of messages) {
      expect(msg.hz).not.toBeNull();
      expect(Math.abs(centsBetween(msg.hz ?? 0, 440))).toBeLessThan(5);
      expect(msg.confidence).toBeGreaterThan(0.9);
    }
  });

  it("WorkletPitchTracker records BAML-compatible samples, recommends bleed hint, and stops cleanly", async () => {
    const trackStop = vi.fn();
    const fakeStream = {
      getTracks: () => [{ stop: trackStop }],
      getAudioTracks: () => [{ readyState: "live", stop: trackStop }],
    } as unknown as MediaStream;

    const fakeWorkletPort: {
      onmessage: ((ev: MessageEvent) => void) | null;
      postMessage: ReturnType<typeof vi.fn>;
    } = {
      onmessage: null,
      postMessage: vi.fn(),
    };
    const fakeWorkletNode = {
      port: fakeWorkletPort,
      connect: vi.fn(),
      disconnect: vi.fn(),
    } as unknown as AudioWorkletNode;

    const fakeGainNode = {
      gain: { setValueAtTime: vi.fn() },
      connect: vi.fn(),
      disconnect: vi.fn(),
    } as unknown as GainNode;

    const fakeAudioContext = {
      state: "running",
      currentTime: 0,
      destination: {} as AudioDestinationNode,
      audioWorklet: { addModule: vi.fn().mockResolvedValue(undefined) },
      resume: vi.fn().mockResolvedValue(undefined),
      createMediaStreamSource: vi.fn().mockReturnValue({
        connect: vi.fn(),
        disconnect: vi.fn(),
      }),
      createGain: vi.fn().mockReturnValue(fakeGainNode),
    } as unknown as AudioContext;

    const getUserMedia = vi.fn().mockResolvedValue(fakeStream);
    const tracker = new WorkletPitchTracker(undefined, {
      getUserMedia,
      createWorkletNode: () => fakeWorkletNode,
      resolveWorkletUrl: async () => "https://example.test/yin-worklet.js",
    });

    const frames = [] as ReturnType<WorkletPitchTracker["ingestWorkletReading"]>[];
    const unsub = tracker.onFrame((frame) => frames.push(frame));

    await tracker.start(fakeAudioContext, fakeStream);
    expect(tracker.isActive).toBe(true);
    expect(tracker.usingLoopbackAec).toBe(true);
    expect(getUserMedia).toHaveBeenCalledWith({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });

    // Simulate clean singing in pocket first, then sustained speaker bleed without AEC.
    await tracker.stop();
    expect(tracker.isActive).toBe(false);
    expect(trackStop).toHaveBeenCalled();

    await tracker.start(fakeAudioContext, null);
    expect(tracker.usingLoopbackAec).toBe(false);

    // 1. Clean dominant singing for 300ms (after 100ms onset grace) -> scored in-pocket by BAML.
    for (let i = 0; i < 6; i++) {
      const t = i * 0.05;
      tracker.updateTarget(1 + t * 1.5, {
        activeMidis: [69],
        accompanimentGain: 1.0,
        myPartMidi: 69,
        phraseIndex: 0,
        msSinceNoteOnset: 120 + i * 50,
      });
      fakeWorkletPort.onmessage?.({
        data: { hz: 440, confidence: 0.94, rms: 0.14, timestampSec: t },
      } as MessageEvent);
    }

    // 2. Sustained low-RMS speaker bleed over ~1.1s -> triggers bleedHintRecommended.
    for (let i = 0; i < 24; i++) {
      const t = 0.35 + i * 0.05;
      tracker.updateTarget(2 + i * 0.08, {
        activeMidis: [69],
        accompanimentGain: 1.0,
        myPartMidi: 69,
        phraseIndex: 0,
        msSinceNoteOnset: 250,
      });
      fakeWorkletPort.onmessage?.({
        data: { hz: 440, confidence: 0.9, rms: 0.02, timestampSec: t },
      } as MessageEvent);
    }

    expect(tracker.bleedHintRecommended).toBe(true);
    const samples = tracker.getRecordedSamples();
    expect(samples.length).toBeGreaterThanOrEqual(20);
    const bleedCount = samples.filter((s) => s.is_bleed_uncertain).length;
    const cleanCount = samples.filter((s) => !s.is_bleed_uncertain).length;
    expect(cleanCount).toBe(6);
    expect(bleedCount).toBeGreaterThanOrEqual(20);

    // Verify recorded samples score cleanly through the real BAML runtime.
    const scored = bamlNode.scorePitchSamplesSync(samples, [
      { index: 0, start_beat: 0, end_beat: 12, section_name: "Verse", caption: null },
    ]);
    expect(scored[0]?.voiced_frames).toBe(4); // first 2 hops held back by the voicing-persistence gate
    expect(scored[0]?.accuracy_pct).toBe(100);

    // Verify frames emitted while paused (isPlaying=false) notify live listeners but do NOT pollute recorded samples.
    const countBeforePaused = tracker.getRecordedSamples().length;
    const framesBeforePaused = frames.length;
    tracker.updateTarget(
      2.5,
      {
        activeMidis: [],
        accompanimentGain: 0,
        myPartMidi: 69,
        phraseIndex: 0,
        msSinceNoteOnset: 200,
      },
      false,
    );
    fakeWorkletPort.onmessage?.({
      data: { hz: 440, confidence: 0.95, rms: 0.14, timestampSec: 2.0 },
    } as MessageEvent);
    expect(frames.length).toBe(framesBeforePaused + 1);
    expect(tracker.getRecordedSamples().length).toBe(countBeforePaused);

    unsub();
    await tracker.dispose();
    expect(tracker.getRecordedSamples()).toEqual([]);
  });

  it("attempts non-blocking resume when allowSuspended is set and tracks quiet laptop vocals with AEC", async () => {
    // 1. Quiet far-field laptop singing (RMS ~0.005) still detects cleanly above default gate.
    const detector = new YinDetector({ windowSamples: 2048 });
    const quietVocal = makeVocalSignal({
      hz: 440,
      sampleRate: 48_000,
      length: 2048,
      amplitude: 0.011, // ~0.0055 RMS
    });
    const quietRes = detector.detect(quietVocal, 48_000);
    expect(quietRes.hz).not.toBeNull();
    expect(Math.abs(centsBetween(quietRes.hz ?? 0, 440))).toBeLessThan(6);

    // 2. Quiet laptop singing (rms 0.012) with active AEC is NOT falsely suppressed as speaker bleed.
    expect(
      isSpeakerBleedUncertain({
        detectedHz: 440,
        rms: 0.012,
        ref: {
          activeMidis: [69],
          accompanimentGain: 1.0,
          myPartMidi: 69,
          phraseIndex: 0,
          msSinceNoteOnset: 250,
        },
        usingLoopbackAec: true,
      }),
    ).toBe(false);

    // 3. Suspended context still receives a non-blocking resume() attempt during auto-mount start.
    const resume = vi.fn().mockResolvedValue(undefined);
    const fakeStream = {
      getTracks: () => [{ stop: vi.fn() }],
      getAudioTracks: () => [{ readyState: "live", stop: vi.fn() }],
    } as unknown as MediaStream;
    const fakeCtx = {
      state: "suspended",
      currentTime: 0,
      destination: {} as AudioDestinationNode,
      audioWorklet: { addModule: vi.fn().mockResolvedValue(undefined) },
      resume,
      createMediaStreamSource: vi.fn().mockReturnValue({
        connect: vi.fn(),
        disconnect: vi.fn(),
      }),
      createGain: vi.fn().mockReturnValue({
        gain: { setValueAtTime: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }),
    } as unknown as AudioContext;
    const fakeNode = {
      port: { onmessage: null, postMessage: vi.fn() },
      connect: vi.fn(),
      disconnect: vi.fn(),
    } as unknown as AudioWorkletNode;

    const tracker = new WorkletPitchTracker(undefined, {
      getUserMedia: vi.fn().mockResolvedValue(fakeStream),
      createWorkletNode: () => fakeNode,
      resolveWorkletUrl: async () => "https://example.test/yin-worklet.js",
    });

    await tracker.start(fakeCtx, fakeStream, { allowSuspended: true });
    expect(resume).toHaveBeenCalledTimes(1);
    expect(tracker.isActive).toBe(true);
    expect(tracker.isContextRunning).toBe(false);
    await tracker.dispose();

    // 4. Even with allowSuspended: false, if Safari's getUserMedia prompt expired the user gesture
    // so AudioContext.resume() stays pending, tracker.start() must NOT deadlock.
    const hangingResume = vi.fn(() => new Promise<void>(() => {}));
    const safariCtx = { ...fakeCtx, resume: hangingResume } as unknown as AudioContext;
    const safariTracker = new WorkletPitchTracker(undefined, {
      getUserMedia: vi.fn().mockResolvedValue(fakeStream),
      createWorkletNode: () => fakeNode,
      resolveWorkletUrl: async () => "https://example.test/yin-worklet.js",
    });
    await safariTracker.start(safariCtx, fakeStream, { allowSuspended: false });
    expect(hangingResume).toHaveBeenCalledTimes(1);
    expect(safariTracker.isActive).toBe(true);
    await safariTracker.dispose();
  });

  it("YinWorkletProcessor detects pitch when a stereo/USB interface feeds audio on channel 2", () => {
    const processor = new YinWorkletProcessor({
      processorOptions: { windowSamples: 2048, hopSize: 512 },
    });
    const messages: Array<{ hz: number | null; rms: number }> = [];
    processor.port.postMessage = (msg: Float64Array) => {
      for (let i = 0; i < msg.length; i += 4) {
        const hz = msg[i] as number;
        messages.push({ hz: Number.isNaN(hz) ? null : hz, rms: msg[i + 2] as number });
      }
    };

    const silenceCh0 = new Float32Array(128);
    const signalCh1 = makeVocalSignal({
      hz: 196, // Tenor G3
      sampleRate: 48_000,
      length: 4096,
      amplitude: 0.2,
    });
    for (let offset = 0; offset < signalCh1.length; offset += 128) {
      const ch1 = signalCh1.subarray(offset, offset + 128);
      processor.process([[silenceCh0, ch1]], [], {});
    }

    expect(messages.length).toBeGreaterThanOrEqual(4);
    expect(messages.some((m) => m.hz !== null && Math.abs(centsBetween(m.hz, 196)) < 6)).toBe(true);
  });

  it("VibratoCenterSmoother flushes history immediately on 1-semitone melodic steps and forgives ±110ms transitions", () => {
    const smoother = new VibratoCenterSmoother(65);
    const c4 = midiToHz(60);
    const cs4 = midiToHz(61);
    for (let i = 0; i < 8; i++) {
      smoother.push(c4, i * 0.006);
    }
    // Step up 1 semitone: within 2 hops (~12ms), smoother should flush old-note history and snap to C#4.
    smoother.push(cs4, 0.054);
    const snappedHz = smoother.push(cs4, 0.06);
    expect(snappedHz).not.toBeNull();
    expect(Math.abs(centsBetween(snappedHz ?? 0, cs4))).toBeLessThan(8);

    // Bidirectional transition grace: early arrival on next note within 110ms of note end counts in-pocket.
    const proc = new PitchFrameProcessor({ voicedRunHops: 1 });
    const boundaryFrame = proc.process({
      detection: { hz: cs4, confidence: 0.94, rms: 0.14 },
      timestampSec: 0.2,
      beat: 0.95,
      ref: {
        activeMidis: [60],
        accompanimentGain: 0,
        myPartMidi: 60,
        phraseIndex: 0,
        msSinceNoteOnset: 400,
        msUntilNoteEnd: 60,
        adjacentPartMidi: 61,
      },
      usingLoopbackAec: false,
    });
    expect(boundaryFrame.zone).toBe("in-pocket");
    expect(boundaryFrame.isOnsetGrace).toBe(true);
  });
});
