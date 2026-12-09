import {
  type ClaimRunsResponse,
  type EmailOtpStartResponse,
  type EmailOtpVerifyResponse,
  getPartNotes,
  type HomePulse,
  type HomeResponse,
  isPartName,
  type MeResponse,
  PART_NAMES,
  PartName,
  type PersonalBestRecord,
  type Phrase,
  type PhraseScore,
  type PitchSample,
  type PracticeRunInput,
  type PracticeRunRecord,
  type RecapSummary,
  type RecordRunResponse,
  type SongDetailResponse,
  type SongScore,
  type SongSearchResponse,
  type UserProfile,
} from "../../shared/baml.js";
import {
  CHORAL_POCKET_CENTS,
  MAX_TEMPO_SCALE,
  MIN_TEMPO_SCALE,
  ONSET_GRACE_MS,
  octaveEquivalentCents,
  type PitchZoomMode,
  type ScaffoldMode,
  type TimbreId,
} from "../../shared/player-contracts.js";
import {
  type MasteryRecord,
  type RunContext,
  type RunInsights,
  upgradeMasteryRecord,
} from "./insights.js";

const STORAGE_KEYS = {
  anonClientId: "choir_dio_anon_client_id",
  preferredPart: "choir_dio_preferred_part",
  anonRuns: "choir_dio_anon_runs",
  personalBests: "choir_dio_personal_bests",
  mastery: "choir_dio_mastery_v1",
  stagePrefs: "choir_dio_stage_prefs",
  bleedHintDismissed: "choir_dio_bleed_hint_dismissed",
} as const;

const MAX_LOCAL_ANON_RUNS = 50;

export interface StoredAnonRun extends PracticeRunInput {
  client_run_id: string;
}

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
  user: UserProfile | null;
  authenticated: boolean;
  personalBests: Record<string, number>;
  mastery: Record<string, MasteryRecord>;
  historyRuns: PracticeRunRecord[];
  anonRunsCount: number;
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

const LATENCY_ALIGN_OFFSETS_MS = [0, -35, -70, -105, -140, -180, -220, 35] as const;

/**
 * Silently calibrates residual per-device audio I/O latency (phone speakers, Android HAL,
 * Bluetooth earbuds) by picking the single global time shift that best aligns sung frames with
 * the score's target notes, plus bidirectional ±110ms boundary transition forgiveness.
 */
export function alignRecordedSamplesForScoring(
  samples: readonly PitchSample[],
  score: SongScore,
  part: PartName,
  effectiveBpm: number,
): PitchSample[] {
  const notes = getPartNotes(score, part);
  if (samples.length < 4 || notes.length === 0 || effectiveBpm <= 0) {
    return samples.slice();
  }

  const beatsPerSec = effectiveBpm / 60;
  const msPerBeat = 60_000 / effectiveBpm;

  const lookupTarget = (beat: number) => {
    let lo = 0;
    let hi = notes.length - 1;
    let idx = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const n = notes[mid];
      if (!n) break;
      const end = n.start_beat + n.duration_beat;
      if (beat >= n.start_beat - 1e-6 && beat < end - 1e-6) {
        idx = mid;
        break;
      }
      if (beat < n.start_beat) {
        hi = mid - 1;
      } else {
        lo = mid + 1;
      }
    }
    if (idx < 0) return null;
    const note = notes[idx];
    if (!note) return null;
    const endBeat = note.start_beat + note.duration_beat;
    const msSinceOnset = Math.max(0, (beat - note.start_beat) * msPerBeat);
    const msUntilEnd = Math.max(0, (endBeat - beat) * msPerBeat);
    let adjMidi: number | null = null;
    if (msSinceOnset <= 110 && idx > 0) {
      const prev = notes[idx - 1];
      if (prev && note.start_beat - (prev.start_beat + prev.duration_beat) <= 0.5) {
        adjMidi = prev.midi;
      }
    } else if (msUntilEnd <= 110 && idx + 1 < notes.length) {
      const next = notes[idx + 1];
      if (next && next.start_beat - endBeat <= 0.5) {
        adjMidi = next.midi;
      }
    }
    return {
      midi: note.midi,
      phraseIndex: note.phrase_index,
      msSinceOnset,
      msUntilEnd,
      adjMidi,
    };
  };

  let bestOffsetMs = 0;
  let bestScore = -1;

  for (const offsetMs of LATENCY_ALIGN_OFFSETS_MS) {
    const deltaBeat = (offsetMs / 1000) * beatsPerSec;
    let inPocket = 0;
    let voiced = 0;
    for (const s of samples) {
      if (
        s.detected_hz == null ||
        s.detected_hz < 50 ||
        s.detected_hz > 1800 ||
        s.confidence < 0.5 ||
        s.is_bleed_uncertain
      ) {
        continue;
      }
      const target = lookupTarget(s.beat + deltaBeat);
      if (!target || target.msSinceOnset < ONSET_GRACE_MS || target.msUntilEnd < 75) continue;
      voiced++;
      let absCents = Math.abs(octaveEquivalentCents(s.detected_hz, target.midi));
      if (absCents > CHORAL_POCKET_CENTS && target.adjMidi !== null) {
        const adjCents = Math.abs(octaveEquivalentCents(s.detected_hz, target.adjMidi));
        if (adjCents < absCents) absCents = adjCents;
      }
      if (absCents <= CHORAL_POCKET_CENTS) {
        inPocket++;
      }
    }
    if (voiced === 0) continue;
    // Small tie-breaker favors 0ms when two offsets produce essentially identical accuracy.
    const metric = inPocket / voiced - Math.abs(offsetMs) * 0.00008;
    if (metric > bestScore) {
      bestScore = metric;
      bestOffsetMs = offsetMs;
    }
  }

  const bestDeltaBeat = (bestOffsetMs / 1000) * beatsPerSec;
  const aligned: PitchSample[] = [];
  for (const s of samples) {
    const shiftedBeat = Math.max(0, s.beat + bestDeltaBeat);
    const target = lookupTarget(shiftedBeat);
    if (!target) continue;
    let targetMidi = target.midi;
    if (
      s.detected_hz != null &&
      target.adjMidi !== null &&
      (target.msSinceOnset <= 110 || target.msUntilEnd <= 110)
    ) {
      const curCents = Math.abs(octaveEquivalentCents(s.detected_hz, target.midi));
      const adjCents = Math.abs(octaveEquivalentCents(s.detected_hz, target.adjMidi));
      if (curCents > CHORAL_POCKET_CENTS && adjCents <= CHORAL_POCKET_CENTS) {
        targetMidi = target.adjMidi;
      }
    }
    aligned.push({
      ...s,
      beat: Math.round(shiftedBeat * 1000) / 1000,
      midi_target: targetMidi,
      phrase_index: target.phraseIndex,
      ms_since_note_onset: target.msUntilEnd < 75 ? 0 : Math.round(target.msSinceOnset * 10) / 10,
    });
  }
  return aligned.length > 0 ? aligned : samples.slice();
}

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
 * account session/OTP/OAuth sync, anonymous run claiming, and song/run APIs.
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
  private user: UserProfile | null = null;
  private authenticated = false;
  private personalBests: Record<string, number> = {};
  private mastery: Record<string, MasteryRecord> = {};
  private historyRuns: PracticeRunRecord[] = [];
  private anonRuns: StoredAnonRun[] = [];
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

    this.anonRuns = this.readJson<StoredAnonRun[]>(STORAGE_KEYS.anonRuns, []);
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
      user: this.user,
      authenticated: this.authenticated,
      personalBests: { ...this.personalBests },
      mastery: cloneMasteryMap(this.mastery),
      historyRuns: [...this.historyRuns],
      anonRunsCount: this.anonRuns.length,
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

    if (this.authenticated) {
      try {
        const res = await this.requestJson<{ user: UserProfile }>("/api/me", {
          method: "PATCH",
          body: JSON.stringify({ preferred_part: part }),
        });
        this.user = res.user;
        this.notify();
      } catch {
        // Keep optimistic local preference when offline.
      }
    }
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

  async loadMe(): Promise<MeResponse> {
    const res = await this.requestJson<MeResponse>("/api/me");
    this.authenticated = Boolean(res.authenticated && res.user);
    this.user = res.user;
    this.historyRuns = res.runs ?? [];
    this.mergePersonalBests(res.personal_bests);

    if (this.authenticated && res.user?.preferred_part && isPartName(res.user.preferred_part)) {
      this.preferredPart = res.user.preferred_part;
      this.safeSetItem(STORAGE_KEYS.preferredPart, this.preferredPart);
    }

    if (this.authenticated && this.anonRuns.length > 0) {
      await this.claimAnonymousRuns();
      const refreshed = await this.requestJson<MeResponse>("/api/me");
      this.historyRuns = refreshed.runs ?? this.historyRuns;
      this.mergePersonalBests(refreshed.personal_bests);
    }

    this.notify();
    return res;
  }

  private mergePersonalBests(list: PersonalBestRecord[] | undefined): void {
    if (!list || list.length === 0) return;
    let changed = false;
    for (const pb of list) {
      const key = bestKey(pb.song_slug, pb.part);
      const current = this.personalBests[key];
      if (current === undefined || pb.best_accuracy_pct > current) {
        this.personalBests[key] = pb.best_accuracy_pct;
        changed = true;
      }
    }
    if (changed) {
      this.safeSetItem(STORAGE_KEYS.personalBests, JSON.stringify(this.personalBests));
    }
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

    const storedRun: StoredAnonRun = {
      ...run,
      completed_at: completedAt,
      client_run_id: clientRunId,
    };

    const key = bestKey(run.song_slug, run.part);
    if (localRecap.mic_enabled && (prevBest === null || localRecap.accuracy_pct > prevBest)) {
      this.personalBests[key] = localRecap.accuracy_pct;
      this.safeSetItem(STORAGE_KEYS.personalBests, JSON.stringify(this.personalBests));
    }

    let finalRecap: RecapSummaryWithInsights = insights ? { ...localRecap, insights } : localRecap;
    let syncedToServer = false;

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
      syncedToServer = true;
    } catch {
      // Offline or transient network failure: preserve run locally for future claim.
    }

    if (!this.authenticated || !syncedToServer) {
      this.anonRuns = [storedRun, ...this.anonRuns].slice(0, MAX_LOCAL_ANON_RUNS);
      this.safeSetItem(STORAGE_KEYS.anonRuns, JSON.stringify(this.anonRuns));
    } else {
      this.historyRuns = [
        {
          id: Date.now(),
          song_slug: run.song_slug,
          part: run.part,
          mic_enabled: run.mic_enabled,
          accuracy_pct: finalRecap.mic_enabled ? finalRecap.accuracy_pct : null,
          weakest_phrase_idx: finalRecap.weakest_phrase_idx ?? null,
          tempo_scale: run.tempo_scale,
          completed_at: completedAt,
        },
        ...this.historyRuns,
      ];
    }

    this.notify();
    return finalRecap;
  }

  async claimAnonymousRuns(): Promise<ClaimRunsResponse> {
    const res = await this.requestJson<ClaimRunsResponse>("/api/me/claim", {
      method: "POST",
      body: JSON.stringify({
        anon_client_id: this.anonClientId,
        runs: this.anonRuns,
        preferred_part: this.preferredPart,
      }),
    });
    if (res.ok) {
      this.anonRuns = [];
      this.safeSetItem(STORAGE_KEYS.anonRuns, "[]");
      if (res.user) {
        this.user = res.user;
      }
      this.notify();
    }
    return res;
  }

  async startEmailOtp(email: string): Promise<EmailOtpStartResponse> {
    return this.requestJson<EmailOtpStartResponse>("/api/auth/email/start", {
      method: "POST",
      body: JSON.stringify({ email: email.trim() }),
    });
  }

  async verifyEmailOtp(email: string, code: string): Promise<EmailOtpVerifyResponse> {
    const res = await this.requestJson<EmailOtpVerifyResponse>("/api/auth/email/verify", {
      method: "POST",
      body: JSON.stringify({
        email: email.trim(),
        code: code.trim(),
        anon_client_id: this.anonClientId,
      }),
    });
    if (res.ok) {
      this.authenticated = true;
      this.user = res.user;
      await this.loadMe().catch(() => undefined);
      this.notify();
    }
    return res;
  }

  getGoogleAuthUrl(redirectTo = "/"): string {
    return `${this.baseUrl}/api/auth/google?redirect_to=${encodeURIComponent(redirectTo)}`;
  }

  async logout(): Promise<void> {
    await this.requestJson<{ ok: boolean }>("/api/auth/logout", {
      method: "POST",
    });
    this.authenticated = false;
    this.user = null;
    this.historyRuns = [];
    this.notify();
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
