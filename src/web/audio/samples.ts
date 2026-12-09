import {
  midiToHz,
  type SampleManifestEntry,
  type SamplePackManifest,
  type TimbreId,
} from "../../shared/player-contracts.js";

export interface NearestSampleMatch {
  sampleMidi: number;
  buffer: AudioBuffer;
  playbackRate: number;
}

export type SampleBankFetchLike = (input: string) => Promise<Response>;

const TIMBRE_BASE_GAIN: Record<TimbreId, number> = {
  piano: 0.94,
  organ: 0.78,
};

/** Maps MIDI pitch (C2..C6) gently across the stereo piano soundstage (-0.22 left .. +0.22 right). */
function pianoRegisterPan(midi: number): number {
  const norm = Math.max(0, Math.min(1, (midi - 36) / 48));
  return (norm * 2 - 1) * 0.22;
}

/** Alternates C-side / C#-side pipe chest layout gently (-0.16..+0.16) for choral organ clarity. */
function organCasePan(midi: number): number {
  const side = midi % 2 === 0 ? -1 : 1;
  const spread = 0.08 + 0.08 * Math.max(0, Math.min(1, (midi - 36) / 48));
  return side * spread;
}

function resolveSampleAssetUrl(entryUrl: string, timbre: TimbreId, sampleBaseUrl: string): string {
  const cleanBase = sampleBaseUrl.replace(/\/+$/, "");
  if (/^https?:\/\//.test(entryUrl)) {
    return entryUrl;
  }
  if (entryUrl.startsWith("/samples/")) {
    return `${cleanBase}${entryUrl.slice("/samples".length)}`;
  }
  if (entryUrl.startsWith("/")) {
    return entryUrl;
  }
  return `${cleanBase}/${timbre}/${entryUrl}`;
}

export class SampleBank {
  private readonly manifests = new Map<TimbreId, SamplePackManifest>();
  private readonly rawBytes = new Map<string, ArrayBuffer>();
  private readonly decodedBuffers = new Map<TimbreId, Map<number, AudioBuffer>>();
  private readonly inflightTimbres = new Map<TimbreId, Promise<void>>();
  private readonly fetchImpl: SampleBankFetchLike | null;
  private sampleBaseUrl: string;

  constructor(options?: { sampleBaseUrl?: string; fetchFn?: SampleBankFetchLike | null }) {
    this.sampleBaseUrl = options?.sampleBaseUrl ?? "/samples";
    this.fetchImpl =
      options?.fetchFn !== undefined
        ? options.fetchFn
        : typeof fetch === "function"
          ? (url) => fetch(url)
          : null;
  }

  setSampleBaseUrl(sampleBaseUrl: string): void {
    if (this.sampleBaseUrl === sampleBaseUrl) return;
    this.sampleBaseUrl = sampleBaseUrl;
    this.manifests.clear();
    this.rawBytes.clear();
    this.decodedBuffers.clear();
    this.inflightTimbres.clear();
  }

  hasDecodedSamples(timbre: TimbreId): boolean {
    const map = this.decodedBuffers.get(timbre);
    return map !== undefined && map.size > 0;
  }

  async preload(timbre: TimbreId, audioContext: AudioContext | null): Promise<void> {
    if (!this.fetchImpl) return;
    const existing = this.inflightTimbres.get(timbre);
    if (existing) {
      await existing;
      if (audioContext) {
        await this.decodeCachedBytes(timbre, audioContext);
      }
      return;
    }

    const job = (async () => {
      const manifest = await this.loadManifest(timbre);
      if (!manifest) return;
      await Promise.all(
        manifest.samples.map(async (entry) => {
          const url = resolveSampleAssetUrl(entry.url, timbre, this.sampleBaseUrl);
          if (!this.rawBytes.has(url)) {
            const bytes = await this.fetchArrayBuffer(url);
            if (bytes) {
              this.rawBytes.set(url, bytes);
            }
          }
        }),
      );
      if (audioContext) {
        await this.decodeCachedBytes(timbre, audioContext);
      }
    })();

    this.inflightTimbres.set(timbre, job);
    try {
      await job;
    } finally {
      this.inflightTimbres.delete(timbre);
    }
  }

  async decodeCachedBytes(timbre: TimbreId, audioContext: AudioContext): Promise<boolean> {
    const manifest = this.manifests.get(timbre);
    if (!manifest) return false;

    let decodedMap = this.decodedBuffers.get(timbre);
    if (!decodedMap) {
      decodedMap = new Map<number, AudioBuffer>();
      this.decodedBuffers.set(timbre, decodedMap);
    }

    const pending = manifest.samples.filter((entry) => !decodedMap.has(entry.midi));
    await Promise.all(
      pending.map(async (entry) => {
        const url = resolveSampleAssetUrl(entry.url, timbre, this.sampleBaseUrl);
        const bytes = this.rawBytes.get(url);
        if (!bytes) return;
        try {
          // Clone buffer because Web Audio decodeAudioData detaches its input ArrayBuffer.
          const buffer = await audioContext.decodeAudioData(bytes.slice(0));
          decodedMap.set(entry.midi, buffer);
        } catch {
          // Ignore individual decode failures; nearest remaining sample or synth fallback covers it.
        }
      }),
    );

    return decodedMap.size > 0;
  }

  pickNearestSample(timbre: TimbreId, targetMidi: number): NearestSampleMatch | null {
    const decodedMap = this.decodedBuffers.get(timbre);
    if (!decodedMap || decodedMap.size === 0) return null;

    let bestMidi = -1;
    let bestDistance = Number.POSITIVE_INFINITY;
    let bestBuffer: AudioBuffer | null = null;

    for (const [sampleMidi, buffer] of decodedMap) {
      const distance = Math.abs(sampleMidi - targetMidi);
      if (distance < bestDistance) {
        bestDistance = distance;
        bestMidi = sampleMidi;
        bestBuffer = buffer;
      }
    }

    if (!bestBuffer || bestMidi < 0) return null;
    return {
      sampleMidi: bestMidi,
      buffer: bestBuffer,
      playbackRate: 2 ** ((targetMidi - bestMidi) / 12),
    };
  }

  private async loadManifest(timbre: TimbreId): Promise<SamplePackManifest | null> {
    const cached = this.manifests.get(timbre);
    if (cached) return cached;
    if (!this.fetchImpl) return null;

    const cleanBase = this.sampleBaseUrl.replace(/\/+$/, "");
    const manifestUrl = `${cleanBase}/${timbre}/manifest.json`;
    try {
      const response = await this.fetchImpl(manifestUrl);
      if (!response.ok) return null;
      const parsed = (await response.json()) as SamplePackManifest;
      if (!Array.isArray(parsed.samples)) return null;
      const valid: SampleManifestEntry[] = parsed.samples.filter(
        (entry) => typeof entry.midi === "number" && typeof entry.url === "string",
      );
      const normalized: SamplePackManifest = {
        timbre,
        format: parsed.format,
        samples: valid,
      };
      this.manifests.set(timbre, normalized);
      return normalized;
    } catch {
      return null;
    }
  }

  private async fetchArrayBuffer(url: string): Promise<ArrayBuffer | null> {
    if (!this.fetchImpl) return null;
    try {
      const response = await this.fetchImpl(url);
      if (!response.ok) return null;
      return await response.arrayBuffer();
    } catch {
      return null;
    }
  }
}

export interface TriggerNoteOptions {
  context: AudioContext;
  destination: AudioNode;
  bank: SampleBank;
  timbre: TimbreId;
  midi: number;
  startTimeSec: number;
  durationSec: number;
  gain: number;
  registerStopHandle: (stopFn: () => void) => (() => void) | undefined;
}

export function triggerMusicalNote(opts: TriggerNoteOptions): { usedSynthFallback: boolean } {
  const { bank, timbre, midi, durationSec, gain } = opts;
  if (gain <= 0.0001 || durationSec <= 0.005) {
    return { usedSynthFallback: false };
  }

  const nearest = bank.pickNearestSample(timbre, midi);
  if (nearest) {
    scheduleSampledVoice({
      ...opts,
      buffer: nearest.buffer,
      playbackRate: nearest.playbackRate,
    });
    return { usedSynthFallback: false };
  }

  scheduleHarmonicSynthVoice(opts);
  return { usedSynthFallback: true };
}

function scheduleSampledVoice(
  opts: TriggerNoteOptions & { buffer: AudioBuffer; playbackRate: number },
): void {
  const {
    context,
    destination,
    timbre,
    midi,
    startTimeSec,
    durationSec,
    gain,
    buffer,
    playbackRate,
    registerStopHandle,
  } = opts;

  const source = context.createBufferSource();
  source.buffer = buffer;
  source.playbackRate.setValueAtTime(playbackRate, startTimeSec);

  const env = context.createGain();
  const baseGain = gain * TIMBRE_BASE_GAIN[timbre];
  // Real Salamander C5 recordings carry authentic hammer attack; church organ pipes speak crisply
  // (~16ms flue speech) and sustain evenly on steady windchest pressure until damper/pallet release.
  const attackSec = Math.min(timbre === "piano" ? 0.0025 : 0.016, durationSec * 0.45);
  const releaseSec = timbre === "piano" ? 0.22 : 0.24;
  const noteEnd = startTimeSec + durationSec;
  const stopSec = noteEnd + releaseSec + 0.035;

  // Guard against exceeding sample duration on long sustained notes by looping organ sustain cleanly.
  const bufferPlayableSec = buffer.duration / Math.max(0.25, playbackRate);
  if (timbre === "organ" && durationSec + releaseSec > bufferPlayableSec * 0.92) {
    source.loop = true;
    source.loopStart = Math.min(0.75, buffer.duration * 0.25);
    source.loopEnd = Math.max(source.loopStart + 0.5, buffer.duration * 0.82);
  }

  env.gain.setValueAtTime(0.0001, startTimeSec);
  env.gain.linearRampToValueAtTime(baseGain, startTimeSec + attackSec);
  env.gain.setValueAtTime(baseGain, Math.max(startTimeSec + attackSec, noteEnd));
  env.gain.exponentialRampToValueAtTime(0.0001, noteEnd + releaseSec);

  let panner: StereoPannerNode | null = null;
  if (typeof context.createStereoPanner === "function") {
    panner = context.createStereoPanner();
    panner.pan.setValueAtTime(
      timbre === "piano" ? pianoRegisterPan(midi) : organCasePan(midi),
      startTimeSec,
    );
    source.connect(env);
    env.connect(panner);
    panner.connect(destination);
  } else {
    source.connect(env);
    env.connect(destination);
  }

  let stopped = false;
  let unregister: (() => void) | undefined;
  const cleanup = () => {
    if (stopped) return;
    stopped = true;
    unregister?.();
    try {
      const now = context.currentTime;
      env.gain.cancelScheduledValues(now);
      env.gain.setValueAtTime(Math.max(env.gain.value, 0.0001), now);
      env.gain.exponentialRampToValueAtTime(0.0001, now + 0.022);
      source.stop(now + 0.03);
    } catch {
      // Node may already have stopped.
    }
  };
  unregister = registerStopHandle(cleanup);
  source.onended = () => {
    stopped = true;
    unregister?.();
    source.disconnect();
    env.disconnect();
    panner?.disconnect();
  };

  source.start(startTimeSec);
  source.stop(stopSec);
}

/**
 * Zero-latency harmonic synthesizer fallback used before .m4a samples finish decoding.
 * Piano uses bright damped harmonics with felt envelope; Church Organ uses an 8' + 4' + 2-2/3'
 * Great Principal Chorus with crisp pipe speech and steady windchest sustain.
 */
function scheduleHarmonicSynthVoice(opts: TriggerNoteOptions): void {
  const {
    context,
    destination,
    timbre,
    midi,
    startTimeSec,
    durationSec,
    gain,
    registerStopHandle,
  } = opts;

  const freq = midiToHz(midi);
  const env = context.createGain();
  const filter = context.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.setValueAtTime(
    timbre === "piano" ? Math.min(4800, freq * 6.5) : Math.min(4400, freq * 7.0),
    startTimeSec,
  );
  filter.Q.setValueAtTime(0.65, startTimeSec);

  const osc1 = context.createOscillator();
  const osc2 = context.createOscillator();
  const osc2Gain = context.createGain();
  let osc3: OscillatorNode | null = null;
  let osc3Gain: GainNode | null = null;

  if (timbre === "piano") {
    osc1.type = "triangle";
    osc1.frequency.setValueAtTime(freq, startTimeSec);
    osc2.type = "sine";
    osc2.frequency.setValueAtTime(freq * 2, startTimeSec);
    osc2Gain.gain.setValueAtTime(0.28, startTimeSec);
    filter.frequency.exponentialRampToValueAtTime(
      Math.max(420, freq * 2.1),
      startTimeSec + Math.min(1.2, durationSec + 0.2),
    );
  } else {
    // Canonical Church Organ Principal Chorus fallback: 8' Principal + 4' Octave + 2-2/3' Twelfth.
    osc1.type = "triangle";
    osc1.frequency.setValueAtTime(freq, startTimeSec);
    osc2.type = "sawtooth";
    osc2.frequency.setValueAtTime(freq * 2, startTimeSec);
    osc2Gain.gain.setValueAtTime(0.32, startTimeSec);
    osc3 = context.createOscillator();
    osc3Gain = context.createGain();
    osc3.type = "sine";
    osc3.frequency.setValueAtTime(freq * 3, startTimeSec);
    osc3Gain.gain.setValueAtTime(0.18, startTimeSec);
  }

  const peak = gain * TIMBRE_BASE_GAIN[timbre] * 0.42;
  const attackSec = Math.min(timbre === "piano" ? 0.006 : 0.016, durationSec * 0.45);
  const releaseSec = timbre === "piano" ? 0.14 : 0.18;
  const noteEnd = startTimeSec + durationSec;

  env.gain.setValueAtTime(0.0001, startTimeSec);
  env.gain.linearRampToValueAtTime(peak, startTimeSec + attackSec);
  if (timbre === "piano") {
    env.gain.exponentialRampToValueAtTime(Math.max(peak * 0.35, 0.0002), noteEnd);
  } else {
    env.gain.setValueAtTime(peak, noteEnd);
  }
  env.gain.exponentialRampToValueAtTime(0.0001, noteEnd + releaseSec);

  osc1.connect(filter);
  osc2.connect(osc2Gain);
  osc2Gain.connect(filter);
  if (osc3 && osc3Gain) {
    osc3.connect(osc3Gain);
    osc3Gain.connect(filter);
  }
  filter.connect(env);
  env.connect(destination);

  let stopped = false;
  let unregister: (() => void) | undefined;
  const cleanup = () => {
    if (stopped) return;
    stopped = true;
    unregister?.();
    try {
      const now = context.currentTime;
      env.gain.cancelScheduledValues(now);
      env.gain.setValueAtTime(Math.max(env.gain.value, 0.0001), now);
      env.gain.exponentialRampToValueAtTime(0.0001, now + 0.018);
      osc1.stop(now + 0.025);
      osc2.stop(now + 0.025);
      osc3?.stop(now + 0.025);
    } catch {
      // Ignore already stopped oscillators.
    }
  };
  unregister = registerStopHandle(cleanup);
  osc1.onended = () => {
    stopped = true;
    unregister?.();
    osc1.disconnect();
    osc2.disconnect();
    osc2Gain.disconnect();
    osc3?.disconnect();
    osc3Gain?.disconnect();
    filter.disconnect();
    env.disconnect();
  };

  osc1.start(startTimeSec);
  osc2.start(startTimeSec);
  osc3?.start(startTimeSec);
  osc1.stop(noteEnd + releaseSec + 0.03);
  osc2.stop(noteEnd + releaseSec + 0.03);
  osc3?.stop(noteEnd + releaseSec + 0.03);
}

/** Subtle wooden breath count-in click (accented on metric downbeats). */
export function triggerCountInClick(
  context: AudioContext,
  destination: AudioNode,
  whenSec: number,
  accented: boolean,
  registerStopHandle: (stopFn: () => void) => (() => void) | undefined,
): void {
  const osc = context.createOscillator();
  const filter = context.createBiquadFilter();
  const env = context.createGain();

  const baseFreq = accented ? 1050 : 760;
  osc.type = "triangle";
  osc.frequency.setValueAtTime(baseFreq, whenSec);
  osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.55, whenSec + 0.035);

  filter.type = "bandpass";
  filter.frequency.setValueAtTime(accented ? 1200 : 880, whenSec);
  filter.Q.setValueAtTime(2.5, whenSec);

  const peak = accented ? 0.24 : 0.14;
  env.gain.setValueAtTime(0.0001, whenSec);
  env.gain.linearRampToValueAtTime(peak, whenSec + 0.002);
  env.gain.exponentialRampToValueAtTime(0.0001, whenSec + 0.055);

  osc.connect(filter);
  filter.connect(env);
  env.connect(destination);

  let stopped = false;
  let unregister: (() => void) | undefined;
  unregister = registerStopHandle(() => {
    if (stopped) return;
    stopped = true;
    unregister?.();
    try {
      osc.stop(context.currentTime + 0.005);
    } catch {
      // Ignore already stopped click.
    }
  });
  osc.onended = () => {
    stopped = true;
    unregister?.();
    osc.disconnect();
    filter.disconnect();
    env.disconnect();
  };

  osc.start(whenSec);
  osc.stop(whenSec + 0.065);
}
