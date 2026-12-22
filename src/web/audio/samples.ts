import {
  midiToHz,
  SAMPLE_BASE_URL,
  type SampleManifestEntry,
  type SamplePackManifest,
  type TimbreId,
} from "../../shared/player-contracts.js";

/** One pitch the score needs. `soft` picks the gentler hammer layer. */
export interface SampleNeed {
  midi: number;
  soft: boolean;
}

export interface SampleMatch {
  entry: SampleManifestEntry;
  buffer: AudioBuffer;
  playbackRate: number;
}

export type SampleBankFetchLike = (input: string) => Promise<Response>;

/** Pitch first, then hammer layer. */
function closestEntry(
  entries: Iterable<SampleManifestEntry>,
  midi: number,
  soft: boolean,
): SampleManifestEntry | null {
  let best: SampleManifestEntry | null = null;
  let bestCost = Number.POSITIVE_INFINITY;
  for (const entry of entries) {
    const cost =
      Math.abs(entry.midi - midi) * 2 + (entry.layer === (soft ? "soft" : "full") ? 0 : 1);
    if (cost < bestCost) {
      best = entry;
      bestCost = cost;
    }
  }
  return best;
}

export class SampleBank {
  private readonly manifests = new Map<TimbreId, Promise<SampleManifestEntry[]>>();
  private readonly rawBytes = new Map<SampleManifestEntry, ArrayBuffer>();
  private readonly decoded = new Map<TimbreId, Map<SampleManifestEntry, AudioBuffer>>();
  private readonly fetchImpl: SampleBankFetchLike | null;
  private wanted = new Set<SampleManifestEntry>();
  private pending: Promise<unknown> = Promise.resolve();

  constructor(options?: { fetchFn?: SampleBankFetchLike | null }) {
    this.fetchImpl =
      options?.fetchFn !== undefined
        ? options.fetchFn
        : typeof fetch === "function"
          ? (url) => fetch(url)
          : null;
  }

  hasDecodedSamples(timbre: TimbreId): boolean {
    return (this.decoded.get(timbre)?.size ?? 0) > 0;
  }

  /** Resolves when the latest preload has settled. */
  get settled(): Promise<unknown> {
    return this.pending;
  }

  /** Fetches only the recordings `needs` can sound, and drops every other decoded buffer. */
  preload(
    timbre: TimbreId,
    audioContext: AudioContext | null,
    needs: readonly SampleNeed[],
  ): Promise<void> {
    const job = this.load(timbre, audioContext, needs);
    this.pending = job;
    return job;
  }

  private async load(
    timbre: TimbreId,
    audioContext: AudioContext | null,
    needs: readonly SampleNeed[],
  ): Promise<void> {
    const entries = await this.loadManifest(timbre);
    const wanted = new Set<SampleManifestEntry>();
    for (const need of needs) {
      const entry = closestEntry(entries, need.midi, need.soft);
      if (entry) wanted.add(entry);
    }
    this.wanted = wanted;
    await Promise.all(
      [...wanted].map(async (entry) => {
        if (this.rawBytes.has(entry) || this.decoded.get(timbre)?.has(entry)) return;
        const bytes = await this.fetchBytes(`${timbre}/${entry.url}`);
        if (bytes) this.rawBytes.set(entry, bytes);
      }),
    );
    if (audioContext) await this.decodeCachedBytes(timbre, audioContext);
    if (this.wanted !== wanted) return;
    // Old buffers stay playable until their replacements are ready.
    for (const map of this.decoded.values()) {
      for (const entry of map.keys()) if (!wanted.has(entry)) map.delete(entry);
    }
    for (const entry of this.rawBytes.keys()) if (!wanted.has(entry)) this.rawBytes.delete(entry);
  }

  async decodeCachedBytes(timbre: TimbreId, audioContext: AudioContext): Promise<boolean> {
    const entries = await this.loadManifest(timbre);
    const map = this.decoded.get(timbre) ?? new Map<SampleManifestEntry, AudioBuffer>();
    this.decoded.set(timbre, map);
    await Promise.all(
      entries.map(async (entry) => {
        const bytes = this.rawBytes.get(entry);
        if (!bytes) return;
        // decodeAudioData detaches its input, so each recording is decoded once.
        this.rawBytes.delete(entry);
        try {
          map.set(entry, await audioContext.decodeAudioData(bytes));
        } catch {
          // The nearest decoded recording or the synth fallback covers it.
        }
      }),
    );
    return map.size > 0;
  }

  pick(timbre: TimbreId, midi: number, soft = false): SampleMatch | null {
    const map = this.decoded.get(timbre);
    const entry = map && closestEntry(map.keys(), midi, soft);
    const buffer = entry && map.get(entry);
    // Past a minor third a shifted recording sounds worse than the synth, except outside the pack.
    if (!buffer || (Math.abs(entry.midi - midi) > 3 && midi >= 33 && midi <= 87)) return null;
    return { entry, buffer, playbackRate: 2 ** ((midi - entry.midi) / 12) };
  }

  private loadManifest(timbre: TimbreId): Promise<SampleManifestEntry[]> {
    const cached = this.manifests.get(timbre);
    if (cached) return cached;
    const job = this.fetchBytes(`${timbre}/manifest.json`).then((bytes) => {
      try {
        if (bytes) {
          const parsed = JSON.parse(new TextDecoder().decode(bytes)) as SamplePackManifest;
          if (Array.isArray(parsed.samples)) return parsed.samples;
        }
      } catch {
        // Fall through and let the next preload retry.
      }
      this.manifests.delete(timbre);
      return [];
    });
    this.manifests.set(timbre, job);
    return job;
  }

  private async fetchBytes(path: string): Promise<ArrayBuffer | null> {
    try {
      const response = await this.fetchImpl?.(`${SAMPLE_BASE_URL}/${path}`);
      return response?.ok ? await response.arrayBuffer() : null;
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
  soft?: boolean;
  startTimeSec: number;
  durationSec: number;
  gain: number;
  registerStopHandle: (stopFn: () => void) => (() => void) | undefined;
}

export function triggerMusicalNote(opts: TriggerNoteOptions): { usedSynthFallback: boolean } {
  if (opts.gain <= 0.0001 || opts.durationSec <= 0.005) {
    return { usedSynthFallback: false };
  }
  const match = opts.bank.pick(opts.timbre, opts.midi, opts.soft);
  if (match) scheduleSampledVoice(opts, match);
  else scheduleHarmonicSynthVoice(opts);
  return { usedSynthFallback: !match };
}

/**
 * Where to enter a pipe's recorded release so it continues the wave the loop was playing. The tail is
 * stored in phase with loopStart, and the loop is a whole number of cycles.
 */
export function releaseOffset(entry: SampleManifestEntry, bufferSec: number): number {
  if (!entry.loop) return entry.releaseAt;
  // Below E3 the 16' rank sounds an octave lower and sets the cycle length.
  const cycle = 1 / midiToHz(entry.midi < 52 ? entry.midi - 12 : entry.midi);
  const phase = (bufferSec - entry.loop[0]) % cycle;
  return entry.releaseAt + (phase < 0 ? phase + cycle : phase);
}

/** Two sources: the note, then what the room or the strings do after the key lifts. */
function scheduleSampledVoice(opts: TriggerNoteOptions, match: SampleMatch): void {
  const { context, destination, timbre, midi, startTimeSec, durationSec, registerStopHandle } =
    opts;
  const { entry, buffer, playbackRate } = match;
  const noteEnd = startTimeSec + durationSec;
  const voice = (gain: number) => {
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.setValueAtTime(playbackRate, startTimeSec);
    const env = context.createGain();
    env.gain.setValueAtTime(0, startTimeSec);
    source.connect(env);
    env.connect(destination);
    return { source, env, gain };
  };

  const note = voice(opts.gain);
  const attackSec = Math.min(timbre === "piano" ? 0.0015 : 0.004, durationSec * 0.45);
  note.env.gain.linearRampToValueAtTime(note.gain, startTimeSec + attackSec);
  note.env.gain.setValueAtTime(note.gain, noteEnd);

  // String resonance fades with the note it came from, about 8 dB per second.
  const tail = voice(entry.loop ? opts.gain : opts.gain * 10 ** (-0.4 * durationSec));
  tail.env.gain.setValueAtTime(0, noteEnd);

  let noteStop: number;
  if (entry.loop) {
    note.source.loop = true;
    note.source.loopStart = entry.loop[0];
    note.source.loopEnd = entry.loop[1];
    noteStop = noteEnd + 0.03;
    note.env.gain.linearRampToValueAtTime(0, noteStop);
    tail.env.gain.linearRampToValueAtTime(tail.gain, noteStop);
  } else {
    // Felt dampers take longer to stop the heavy bass strings.
    const damperSec = 0.035 + 0.055 * Math.max(0, Math.min(1, (72 - midi) / 36));
    note.env.gain.setTargetAtTime(0, noteEnd, damperSec);
    noteStop = noteEnd + damperSec * 8;
    tail.env.gain.linearRampToValueAtTime(tail.gain, noteEnd + 0.02);
  }

  let live = 2;
  let stopped = false;
  let unregister: (() => void) | undefined;
  unregister = registerStopHandle(() => {
    if (stopped) return;
    stopped = true;
    unregister?.();
    const now = context.currentTime;
    for (const { source, env } of [note, tail]) {
      try {
        const level = env.gain.value;
        env.gain.cancelScheduledValues(now);
        env.gain.setValueAtTime(level, now);
        env.gain.linearRampToValueAtTime(0, now + 0.025);
        source.stop(now + 0.03);
      } catch {
        // The source may already have stopped.
      }
    }
  });
  for (const { source, env } of [note, tail]) {
    source.onended = () => {
      source.disconnect();
      env.disconnect();
      if (--live === 0) {
        stopped = true;
        unregister?.();
      }
    };
  }

  note.source.start(startTimeSec);
  note.source.stop(noteStop);
  tail.source.start(noteEnd, releaseOffset(entry, durationSec * playbackRate));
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
    // Canonical Church Organ Principal Chorus fallback: 8' Principal + 4' Octave.
    osc1.type = "sawtooth";
    osc1.frequency.setValueAtTime(freq, startTimeSec);
    osc2.type = "triangle";
    osc2.frequency.setValueAtTime(freq * 2, startTimeSec);
    osc2Gain.gain.setValueAtTime(0.45, startTimeSec);
  }

  const peak = gain * (timbre === "piano" ? 0.39 : 0.33);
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
    filter.disconnect();
    env.disconnect();
  };

  osc1.start(startTimeSec);
  osc2.start(startTimeSec);
  osc1.stop(noteEnd + releaseSec + 0.03);
  osc2.stop(noteEnd + releaseSec + 0.03);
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
