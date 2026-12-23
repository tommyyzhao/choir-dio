import {
  SAMPLE_BASE_URL,
  type SampleManifestEntry,
  type SamplePackManifest,
  type TimbreId,
} from "../../../src/shared/player-contracts.js";
import type { Mixer } from "./mixer.js";

/** Recordings decoded at once. Each is briefly held at full size. */
const DECODERS = 4;

/** One pitch the score needs. `soft` picks the gentler hammer layer. */
export interface SampleNeed {
  midi: number;
  soft: boolean;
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
  /** Recordings the mixer holds, by its ids. */
  private readonly decoded = new Map<TimbreId, Map<SampleManifestEntry, number>>();
  private readonly fetchImpl: SampleBankFetchLike | null;
  private wanted = new Set<SampleManifestEntry>();
  /** Stays known while the next song has not started its audio yet. */
  private mixer: Mixer | null = null;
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

  /** Fetches only the recordings `needs` can sound, and drops every other one. */
  preload(timbre: TimbreId, mixer: Mixer | null, needs: readonly SampleNeed[]): Promise<void> {
    this.mixer = mixer ?? this.mixer;
    const job = this.load(timbre, needs);
    this.pending = job;
    return job;
  }

  private async load(timbre: TimbreId, needs: readonly SampleNeed[]): Promise<void> {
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
    if (this.mixer) await this.decodeCachedBytes(timbre, this.mixer);
    if (this.wanted !== wanted) return;
    // Old recordings stay playable until their replacements are ready.
    for (const map of this.decoded.values()) {
      for (const [entry, id] of map) {
        if (wanted.has(entry)) continue;
        map.delete(entry);
        this.mixer?.drop(id);
      }
    }
    for (const entry of this.rawBytes.keys()) if (!wanted.has(entry)) this.rawBytes.delete(entry);
  }

  async decodeCachedBytes(timbre: TimbreId, mixer: Mixer): Promise<boolean> {
    const entries = (await this.loadManifest(timbre)).filter((e) => this.rawBytes.has(e));
    const map = this.decoded.get(timbre) ?? new Map<SampleManifestEntry, number>();
    this.decoded.set(timbre, map);
    const decodeNext = async (): Promise<void> => {
      const entry = entries.pop();
      if (!entry) return;
      const bytes = this.rawBytes.get(entry);
      // Decoding detaches its input, so each recording is decoded once.
      this.rawBytes.delete(entry);
      try {
        const id = bytes && (await mixer.add(bytes, entry));
        if (!id) return decodeNext();
        if (map.has(entry)) mixer.drop(id);
        else map.set(entry, id);
      } catch {
        // The nearest decoded recording or the synth fallback covers it. Bytes that were never
        // read wait for the mixer's next start.
        if (bytes?.byteLength) this.rawBytes.set(entry, bytes);
      }
      return decodeNext();
    };
    await Promise.all(Array.from({ length: DECODERS }, decodeNext));
    return map.size > 0;
  }

  /** The mixer's id of the best recording for a pitch. */
  pick(timbre: TimbreId, midi: number, soft = false): number | null {
    const map = this.decoded.get(timbre);
    const entry = map && closestEntry(map.keys(), midi, soft);
    // Past a minor third a shifted recording sounds worse than the synth, except outside the pack.
    if (!entry || (Math.abs(entry.midi - midi) > 3 && midi >= 33 && midi <= 87)) return null;
    return map.get(entry) ?? null;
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
