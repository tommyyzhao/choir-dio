import {
  getPartNotes,
  type HomePulse,
  type HomeResponse,
  isPartName,
  PART_NAMES,
  PartName,
  type Phrase,
  type PhraseScore,
  type PitchSample,
  type PracticeRunInput,
  type RecapSummary,
  type RecordRunResponse,
  type SongDetailResponse,
  type SongScore,
  type SongSearchResponse,
} from "../../../src/shared/baml.js";
import {
  CHORAL_POCKET_CENTS,
  MAX_TEMPO_SCALE,
  MIN_TEMPO_SCALE,
  ONSET_GRACE_MS,
  octaveEquivalentCents,
  type PitchZoomMode,
  type ScaffoldMode,
  type TimbreId,
} from "../../../src/shared/player-contracts.js";
import {
  type MasteryRecord,
  type RunContext,
  type RunInsights,
  upgradeMasteryRecord,
} from "./insights.js";

const STORAGE_KEYS = {
  anonClientId: "choir_dio_anon_client_id",
  preferredPart: "choir_dio_preferred_part",
  personalBests: "choir_dio_personal_bests",
  mastery: "choir_dio_mastery_v1",
  stagePrefs: "choir_dio_stage_prefs",
  bleedHintDismissed: "choir_dio_bleed_hint_dismissed",
} as const;

export type PersistedViewMode = "split" | "sheet" | "pitch";

export interface StagePreferences {
  timbre: TimbreId;
  tempoScale: number;
  tempoBySlug: Record<string, number>;
  viewMode: PersistedViewMode;
  countInEnabled: boolean;
  zoomMode: PitchZoomMode;
  scaffoldMode: ScaffoldMode;
}

export type FetchLike = (
  input: Parameters<typeof fetch>[0],
  init?: Parameters<typeof fetch>[1],
) => Promise<Response>;

export interface ClientSessionOptions {
  storage?: Storage | null;
  fetchFn?: FetchLike;
  baseUrl?: string;
}

export interface ClientSessionSnapshot {
  anonClientId: string;
  preferredPart: PartName;
  personalBests: Record<string, number>;
  mastery: Record<string, MasteryRecord>;
  prefs: StagePreferences;
  bleedHintDismissed: boolean;
}

export type RecapSummaryWithInsights = RecapSummary & {
  insights?: RunInsights;
};

const DEFAULT_PREFS: StagePreferences = {
  timbre: "piano",
  tempoScale: 1,
  tempoBySlug: {},
  viewMode: "split",
  countInEnabled: true,
  zoomMode: "my-part",
  scaffoldMode: "lead",
};

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

function generateClientUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const rand = Math.random().toString(16).slice(2, 10);
  const ts = Date.now().toString(16);
  return `anon-${ts}-${rand}`;
}

export function bestKey(songSlug: string, part: PartName): string {
  return `${songSlug}::${part}`;
}

function roundTenths(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * Safari before 18.4 never reports output latency, so a Bluetooth singer's samples all land late.
 * There, and only there, shift the whole take by the delay that fits the score best. Samples near a
 * note change are marked as onsets, which scoring skips.
 */
export function alignUnreportedLatency(
  samples: readonly PitchSample[],
  score: SongScore,
  part: PartName,
  unitsPerMin: number,
): PitchSample[] {
  // ponytail: samples do not say which verse they are from, so a song whose verses differ in notes stays as heard.
  if (score.verse_music?.length) return samples.slice();
  const notes = getPartNotes(score, part);
  const beatsPerMs = unitsPerMin / 60_000;
  let best: PitchSample[] = [];
  let bestScore = -1;
  for (let lateMs = 0; lateMs <= 240; lateMs += 30) {
    const shifted: PitchSample[] = [];
    let graded = 0;
    let hits = 0;
    for (const sample of samples) {
      const beat = sample.beat - lateMs * beatsPerMs;
      const note = notes.find((n) => beat >= n.start_beat && beat < n.start_beat + n.duration_beat);
      if (!note) continue;
      const sinceOnset = (beat - note.start_beat) / beatsPerMs;
      const untilEnd = (note.start_beat + note.duration_beat - beat) / beatsPerMs;
      const settled = sinceOnset >= ONSET_GRACE_MS && untilEnd >= ONSET_GRACE_MS;
      shifted.push({
        ...sample,
        beat,
        midi_target: note.midi,
        phrase_index: note.phrase_index,
        ms_since_note_onset: settled ? sinceOnset : 0,
      });
      if (!settled || !sample.detected_hz || sample.is_bleed_uncertain) continue;
      graded++;
      const cents = octaveEquivalentCents(sample.detected_hz, note.midi);
      if (Math.abs(cents) <= CHORAL_POCKET_CENTS) hits++;
    }
    // Prefer the smaller delay when two fit about equally.
    const fit = graded > 0 ? hits / graded - lateMs * 0.0001 : -1;
    if (fit > bestScore) {
      best = shifted;
      bestScore = fit;
    }
  }
  return bestScore < 0 ? samples.slice() : best;
}

/** Grade the same compensated beat and transition target used for live feedback. */
export function scoreSamplesLocally(
  samples: readonly PitchSample[],
  phrases: readonly Phrase[],
): PhraseScore[] {
  return phrases.map((phrase) => {
    let voiced = 0;
    let inPocket = 0;
    let sumAbsCents = 0;
    for (const s of samples) {
      if (s.phrase_index !== phrase.index) continue;
      if (
        s.detected_hz == null ||
        s.detected_hz < 50 ||
        s.detected_hz > 1800 ||
        s.confidence < 0.5 ||
        s.is_bleed_uncertain ||
        s.ms_since_note_onset < ONSET_GRACE_MS
      ) {
        continue;
      }
      const absCents = Math.abs(octaveEquivalentCents(s.detected_hz, s.midi_target));
      voiced += 1;
      sumAbsCents += absCents;
      if (absCents <= CHORAL_POCKET_CENTS) {
        inPocket += 1;
      }
    }
    if (voiced === 0) {
      return {
        phrase_index: phrase.index,
        section_name: phrase.section_name ?? null,
        accuracy_pct: 0,
        voiced_frames: 0,
        in_pocket_frames: 0,
        mean_abs_cents: 0,
      };
    }
    return {
      phrase_index: phrase.index,
      section_name: phrase.section_name ?? null,
      accuracy_pct: roundTenths((inPocket * 100) / voiced),
      voiced_frames: voiced,
      in_pocket_frames: inPocket,
      mean_abs_cents: roundTenths(sumAbsCents / voiced),
    };
  });
}

export function computeLocalRecap(
  run: PracticeRunInput,
  phrases: readonly Phrase[],
  previousBestPct: number | null,
): RecapSummary {
  if (!run.mic_enabled) {
    return {
      song_slug: run.song_slug,
      part: run.part,
      mic_enabled: false,
      accuracy_pct: 0,
      previous_best_pct: previousBestPct,
      personal_best_delta: null,
      is_new_personal_best: false,
      phrase_scores: [],
      weakest_phrase_idx: null,
      weakest_phrase_label: null,
      total_voiced_frames: 0,
      summary_line: "Completed",
    };
  }

  const totalVoiced = run.phrase_scores.reduce((acc, ps) => acc + ps.voiced_frames, 0);
  const totalInPocket = run.phrase_scores.reduce((acc, ps) => acc + ps.in_pocket_frames, 0);
  const accuracy =
    totalVoiced > 0
      ? roundTenths((totalInPocket * 100) / totalVoiced)
      : roundTenths(run.accuracy_pct ?? 0);

  const delta = previousBestPct !== null ? roundTenths(accuracy - previousBestPct) : null;
  const isNewPb = previousBestPct !== null && accuracy > previousBestPct;

  let weakest: PhraseScore | null = null;
  for (const ps of run.phrase_scores) {
    if (ps.voiced_frames <= 0) continue;
    if (
      !weakest ||
      ps.accuracy_pct < weakest.accuracy_pct ||
      (ps.accuracy_pct === weakest.accuracy_pct && ps.mean_abs_cents > weakest.mean_abs_cents)
    ) {
      weakest = ps;
    }
  }

  const weakestIdx = weakest ? weakest.phrase_index : (run.weakest_phrase_idx ?? null);
  let weakestLabel: string | null = null;
  if (weakestIdx !== null) {
    const phrase = phrases[weakestIdx];
    const sec = weakest?.section_name?.trim() || phrase?.section_name?.trim();
    weakestLabel = sec ? `${sec} (Phrase ${weakestIdx + 1})` : `Phrase ${weakestIdx + 1}`;
  }

  const accInt = Math.round(accuracy);
  let summaryLine = `${accInt}% · First run`;
  if (delta !== null) {
    const rounded = Math.round(delta);
    if (rounded > 0) {
      summaryLine = `${accInt}% (+${rounded}% personal best)`;
    } else if (rounded < 0) {
      summaryLine = `${accInt}% (${rounded}% vs best)`;
    } else {
      summaryLine = `${accInt}% (matched personal best)`;
    }
  }

  return {
    song_slug: run.song_slug,
    part: run.part,
    mic_enabled: true,
    accuracy_pct: accuracy,
    previous_best_pct: previousBestPct,
    personal_best_delta: delta,
    is_new_personal_best: isNewPb,
    phrase_scores: run.phrase_scores,
    weakest_phrase_idx: weakestIdx,
    weakest_phrase_label: weakestLabel,
    total_voiced_frames: totalVoiced,
    summary_line: summaryLine,
  };
}

export function buildEmptyPulse(
  serviceSlug = "this-sunday",
  serviceLabel = "This Sunday",
): HomePulse {
  return {
    service_slug: serviceSlug,
    service_label: serviceLabel,
    total_parts_rehearsed: 0,
    by_part: PART_NAMES.map((part) => ({ part, count: 0 })),
    display_text: `0 parts rehearsed for ${serviceLabel} · Soprano 0 · Alto 0 · Tenor 0 · Bass 0`,
  };
}

function cloneMasteryRecord(record: MasteryRecord): MasteryRecord {
  return {
    ...record,
    bestByRung: { ...record.bestByRung },
  };
}

function cloneMasteryMap(map: Record<string, MasteryRecord>): Record<string, MasteryRecord> {
  const out: Record<string, MasteryRecord> = {};
  for (const [key, value] of Object.entries(map)) {
    if (value) {
      out[key] = cloneMasteryRecord(value);
    }
  }
  return out;
}

function normalizeServerRecap(
  serverRecap: RecapSummary,
  localRecap: RecapSummary,
  localPrevBest: number | null,
): RecapSummary {
  if (!serverRecap.mic_enabled) {
    return serverRecap;
  }
  const serverPrev =
    typeof serverRecap.previous_best_pct === "number" &&
    Number.isFinite(serverRecap.previous_best_pct)
      ? serverRecap.previous_best_pct
      : null;
  const effectivePrevBest =
    localPrevBest !== null && serverPrev !== null
      ? Math.max(localPrevBest, serverPrev)
      : (localPrevBest ?? serverPrev);

  const accuracy = roundTenths(serverRecap.accuracy_pct);
  const accInt = Math.round(accuracy);
  const delta = effectivePrevBest !== null ? roundTenths(accuracy - effectivePrevBest) : null;
  const isNewPb = effectivePrevBest !== null && accuracy > effectivePrevBest;

  let summaryLine = `${accInt}% · First run`;
  if (delta !== null) {
    const rounded = Math.round(delta);
    if (rounded > 0) {
      summaryLine = `${accInt}% (+${rounded}% personal best)`;
    } else if (rounded < 0) {
      summaryLine = `${accInt}% (${rounded}% vs best)`;
    } else {
      summaryLine = `${accInt}% (matched personal best)`;
    }
  }

  return {
    ...serverRecap,
    accuracy_pct: accuracy,
    previous_best_pct: effectivePrevBest,
    personal_best_delta: delta,
    is_new_personal_best: isNewPb,
    phrase_scores:
      serverRecap.phrase_scores.length > 0 ? serverRecap.phrase_scores : localRecap.phrase_scores,
    summary_line: summaryLine,
  };
}

/**
 * Deep client state & API module owning anonymous localStorage persistence,
 * and song/run APIs.
 */
export class ClientSession {
  private readonly storage: Storage;
  private readonly fetchFn: FetchLike;
  private readonly baseUrl: string;
  private readonly listeners = new Set<() => void>();
  private readonly songDetailCache = new Map<string, SongDetailResponse>();
  private readonly songDetailPending = new Map<string, Promise<SongDetailResponse>>();

  private anonClientId: string;
  private preferredPart: PartName;
  private personalBests: Record<string, number> = {};
  private mastery: Record<string, MasteryRecord> = {};
  private prefs: StagePreferences;
  private bleedHintDismissed: boolean;

  constructor(options: ClientSessionOptions = {}) {
    this.storage =
      options.storage ??
      (typeof window !== "undefined" && window.localStorage
        ? window.localStorage
        : createMemoryStorage());
    this.fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
    this.baseUrl = options.baseUrl ?? "";

    const existingId = this.storage.getItem(STORAGE_KEYS.anonClientId);
    if (existingId && existingId.trim().length > 0) {
      this.anonClientId = existingId;
    } else {
      this.anonClientId = generateClientUuid();
      this.safeSetItem(STORAGE_KEYS.anonClientId, this.anonClientId);
    }

    const storedPart = this.storage.getItem(STORAGE_KEYS.preferredPart);
    this.preferredPart = storedPart && isPartName(storedPart) ? storedPart : PartName.Soprano;

    this.personalBests = this.readJson<Record<string, number>>(STORAGE_KEYS.personalBests, {});
    const storedMastery = this.readJson<Record<string, MasteryRecord>>(STORAGE_KEYS.mastery, {});
    this.mastery =
      storedMastery && typeof storedMastery === "object" && !Array.isArray(storedMastery)
        ? storedMastery
        : {};
    const storedPrefs = this.readJson<Partial<StagePreferences>>(STORAGE_KEYS.stagePrefs, {});
    const storedTempoBySlug =
      storedPrefs.tempoBySlug &&
      typeof storedPrefs.tempoBySlug === "object" &&
      !Array.isArray(storedPrefs.tempoBySlug)
        ? { ...storedPrefs.tempoBySlug }
        : {};
    const storedViewMode: PersistedViewMode =
      storedPrefs.viewMode === "sheet" || storedPrefs.viewMode === "pitch"
        ? storedPrefs.viewMode
        : "split";
    const rawTimbre = storedPrefs.timbre as string | undefined;
    const storedTimbre: TimbreId = rawTimbre === "organ" || rawTimbre === "pad" ? "organ" : "piano";
    this.prefs = {
      ...DEFAULT_PREFS,
      ...storedPrefs,
      timbre: storedTimbre,
      tempoBySlug: storedTempoBySlug,
      viewMode: storedViewMode,
    };
    this.bleedHintDismissed = this.storage.getItem(STORAGE_KEYS.bleedHintDismissed) === "1";
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getSnapshot(): ClientSessionSnapshot {
    return {
      anonClientId: this.anonClientId,
      preferredPart: this.preferredPart,
      personalBests: { ...this.personalBests },
      mastery: cloneMasteryMap(this.mastery),
      prefs: { ...this.prefs, tempoBySlug: { ...this.prefs.tempoBySlug } },
      bleedHintDismissed: this.bleedHintDismissed,
    };
  }

  getAnonClientId(): string {
    return this.anonClientId;
  }

  getPreferredPart(): PartName {
    return this.preferredPart;
  }

  getPersonalBest(songSlug: string, part: PartName): number | null {
    const val = this.personalBests[bestKey(songSlug, part)];
    return typeof val === "number" && Number.isFinite(val) ? val : null;
  }

  getMastery(songSlug: string, part: PartName): MasteryRecord | null {
    const record = this.mastery[bestKey(songSlug, part)];
    return record ? cloneMasteryRecord(record) : null;
  }

  recordRunMastery(
    songSlug: string,
    part: PartName,
    insights: RunInsights,
    ctx: RunContext,
    accuracyPct?: number,
  ): MasteryRecord {
    const key = bestKey(songSlug, part);
    const existing = this.mastery[key] ?? null;
    const updated = upgradeMasteryRecord(existing, insights, ctx, accuracyPct);
    this.mastery[key] = updated;
    this.safeSetItem(STORAGE_KEYS.mastery, JSON.stringify(this.mastery));

    if (insights.meetsCoverage) {
      const currentPb = this.personalBests[key];
      if (currentPb === undefined || updated.bestPct > currentPb) {
        this.personalBests[key] = updated.bestPct;
        this.safeSetItem(STORAGE_KEYS.personalBests, JSON.stringify(this.personalBests));
      }
    }

    this.notify();
    return cloneMasteryRecord(updated);
  }

  getPrefs(): StagePreferences {
    return { ...this.prefs, tempoBySlug: { ...this.prefs.tempoBySlug } };
  }

  getSongTempoScale(songSlug: string): number {
    const val = this.prefs.tempoBySlug[songSlug];
    return typeof val === "number" &&
      Number.isFinite(val) &&
      val >= MIN_TEMPO_SCALE &&
      val <= MAX_TEMPO_SCALE
      ? val
      : 1;
  }

  setSongTempoScale(songSlug: string, scale: number): void {
    const clamped = Number.isFinite(scale)
      ? Math.max(MIN_TEMPO_SCALE, Math.min(MAX_TEMPO_SCALE, scale))
      : 1;
    const nextMap = { ...this.prefs.tempoBySlug };
    if (Math.abs(clamped - 1) < 0.0005) {
      delete nextMap[songSlug];
    } else {
      nextMap[songSlug] = Math.round(clamped * 10000) / 10000;
    }
    this.prefs = { ...this.prefs, tempoBySlug: nextMap };
    this.safeSetItem(STORAGE_KEYS.stagePrefs, JSON.stringify(this.prefs));
    this.notify();
  }

  updatePrefs(patch: Partial<StagePreferences>): StagePreferences {
    this.prefs = {
      ...this.prefs,
      ...patch,
      tempoBySlug: patch.tempoBySlug ? { ...patch.tempoBySlug } : { ...this.prefs.tempoBySlug },
    };
    this.safeSetItem(STORAGE_KEYS.stagePrefs, JSON.stringify(this.prefs));
    this.notify();
    return this.getPrefs();
  }

  dismissBleedHint(): void {
    this.bleedHintDismissed = true;
    this.safeSetItem(STORAGE_KEYS.bleedHintDismissed, "1");
    this.notify();
  }

  async setPreferredPart(part: PartName): Promise<void> {
    this.preferredPart = part;
    this.safeSetItem(STORAGE_KEYS.preferredPart, part);
    this.notify();
  }

  async loadHome(): Promise<HomeResponse> {
    const data = await this.requestJson<HomeResponse>("/api/home");
    return {
      service_set: data.service_set ?? null,
      pulse: data.pulse ?? buildEmptyPulse(),
    };
  }

  async searchArchive(query: string): Promise<SongSearchResponse> {
    const qs = query.trim() ? `?q=${encodeURIComponent(query.trim())}` : "";
    return this.requestJson<SongSearchResponse>(`/api/songs${qs}`);
  }

  getCachedSong(slug: string): SongDetailResponse | null {
    return this.songDetailCache.get(slug) ?? null;
  }

  async loadSong(slug: string): Promise<SongDetailResponse> {
    const cached = this.songDetailCache.get(slug);
    if (cached) return cached;

    const inflight = this.songDetailPending.get(slug);
    if (inflight) return inflight;

    const promise = this.requestJson<SongDetailResponse>(`/api/songs/${encodeURIComponent(slug)}`)
      .then((detail) => {
        this.songDetailCache.set(slug, detail);
        return detail;
      })
      .finally(() => {
        this.songDetailPending.delete(slug);
      });

    this.songDetailPending.set(slug, promise);
    return promise;
  }

  async submitRun(
    run: PracticeRunInput,
    phrases: readonly Phrase[],
    serviceSlug?: string | null,
    insights?: RunInsights,
  ): Promise<RecapSummaryWithInsights> {
    const prevBest = this.getPersonalBest(run.song_slug, run.part);
    const localRecap = computeLocalRecap(run, phrases, prevBest);
    const clientRunId = generateClientUuid();
    const completedAt = run.completed_at ?? new Date().toISOString();

    const key = bestKey(run.song_slug, run.part);
    if (localRecap.mic_enabled && (prevBest === null || localRecap.accuracy_pct > prevBest)) {
      this.personalBests[key] = localRecap.accuracy_pct;
      this.safeSetItem(STORAGE_KEYS.personalBests, JSON.stringify(this.personalBests));
    }

    let finalRecap: RecapSummaryWithInsights = insights ? { ...localRecap, insights } : localRecap;

    try {
      const payload = {
        ...run,
        completed_at: completedAt,
        anon_client_id: this.anonClientId,
        service_slug: serviceSlug ?? undefined,
        client_run_id: clientRunId,
      };
      const serverResp = await this.requestJson<RecordRunResponse>("/api/runs", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      if (serverResp.recap) {
        const normalized = normalizeServerRecap(serverResp.recap, localRecap, prevBest);
        finalRecap = insights ? { ...normalized, insights } : normalized;
        if (finalRecap.mic_enabled) {
          const nextBest =
            prevBest === null
              ? finalRecap.accuracy_pct
              : Math.max(prevBest, finalRecap.accuracy_pct);
          if (this.personalBests[key] !== nextBest) {
            this.personalBests[key] = nextBest;
            this.safeSetItem(STORAGE_KEYS.personalBests, JSON.stringify(this.personalBests));
          }
        }
      }
    } catch {
      // Offline: keep the local recap.
    }

    this.notify();
    return finalRecap;
  }

  private async requestJson<T>(path: string, init?: RequestInit): Promise<T> {
    const headers = new Headers(init?.headers);
    if (init?.body && !headers.has("content-type")) {
      headers.set("content-type", "application/json");
    }
    const response = await this.fetchFn(`${this.baseUrl}${path}`, {
      ...init,
      headers,
      credentials: "include",
    });
    if (!response.ok) {
      let message = `HTTP ${response.status}`;
      try {
        const body = (await response.json()) as { error?: string; message?: string };
        message = body.error || body.message || message;
      } catch {
        // Use HTTP status fallback.
      }
      throw new Error(message);
    }
    return (await response.json()) as T;
  }

  private readJson<T>(key: string, fallback: T): T {
    const raw = this.storage.getItem(key);
    if (!raw) return fallback;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  }

  private safeSetItem(key: string, value: string): void {
    try {
      this.storage.setItem(key, value);
    } catch {
      // Ignore storage quota errors in constrained private browsing tabs.
    }
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }
}
