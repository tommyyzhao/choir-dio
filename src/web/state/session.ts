import {
  type HomePulse,
  isPartName,
  PART_NAMES,
  PartName,
  type Phrase,
  type PhraseScore,
  type PitchSample,
  type PracticeRunInput,
  type RecapSummary,
  type ServiceSet,
  type SongScore,
  type SongSummary,
} from "../../shared/baml.js";
import {
  CHORAL_POCKET_CENTS,
  ONSET_GRACE_MS,
  octaveEquivalentCents,
  type PitchZoomMode,
  type ScaffoldMode,
  type TimbreId,
} from "../../shared/player-contracts.js";

const STORAGE_KEYS = {
  anonClientId: "choir_dio_anon_client_id",
  preferredPart: "choir_dio_preferred_part",
  anonRuns: "choir_dio_anon_runs",
  personalBests: "choir_dio_personal_bests",
  stagePrefs: "choir_dio_stage_prefs",
  bleedHintDismissed: "choir_dio_bleed_hint_dismissed",
} as const;

const MAX_LOCAL_ANON_RUNS = 50;

export interface UserProfile {
  id: number;
  email: string | null;
  display_name: string | null;
  preferred_part: PartName | null;
}

export interface PracticeRunRecord {
  id: number;
  song_slug: string;
  song_title?: string | null;
  part: PartName;
  mic_enabled: boolean;
  accuracy_pct: number | null;
  phrase_scores: PhraseScore[];
  weakest_phrase_idx: number | null;
  tempo_scale: number;
  completed_at: string;
}

export interface PersonalBestRecord {
  song_slug: string;
  part: PartName;
  best_accuracy_pct: number;
}

export interface StoredAnonRun extends PracticeRunInput {
  client_run_id: string;
}

export interface StagePreferences {
  timbre: TimbreId;
  tempoScale: number;
  countInEnabled: boolean;
  zoomMode: PitchZoomMode;
  scaffoldMode: ScaffoldMode;
}

export interface HomeResponse {
  service_set: ServiceSet | null;
  pulse: HomePulse;
}

export interface SongsSearchResponse {
  songs: SongSummary[];
  query: string;
}

export interface SongDetailResponse {
  song: SongSummary;
  score: SongScore;
}

export interface MeResponse {
  authenticated: boolean;
  user: UserProfile | null;
  runs: PracticeRunRecord[];
  personal_bests: PersonalBestRecord[];
}

export interface SubmitRunResponse {
  run_id: number;
  completed_at: string;
  recap: RecapSummary;
}

export interface EmailStartResponse {
  ok: boolean;
  expires_in_sec: number;
  dev_code?: string;
}

export interface EmailVerifyResponse {
  ok: boolean;
  user: UserProfile;
  claimed_count: number;
}

export interface ClaimResponse {
  ok: boolean;
  claimed_count: number;
  imported_count: number;
  user: UserProfile | null;
}

export interface ClientSessionOptions {
  storage?: Storage | null;
  fetchFn?: typeof fetch;
  baseUrl?: string;
}

export interface ClientSessionSnapshot {
  anonClientId: string;
  preferredPart: PartName;
  user: UserProfile | null;
  authenticated: boolean;
  personalBests: Record<string, number>;
  historyRuns: PracticeRunRecord[];
  anonRunsCount: number;
  prefs: StagePreferences;
  bleedHintDismissed: boolean;
}

const DEFAULT_PREFS: StagePreferences = {
  timbre: "piano",
  tempoScale: 1,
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
      summary_line: "Practice Logged",
    };
  }

  const totalVoiced = run.phrase_scores.reduce((acc, ps) => acc + ps.voiced_frames, 0);
  const totalInPocket = run.phrase_scores.reduce((acc, ps) => acc + ps.in_pocket_frames, 0);
  const accuracy =
    totalVoiced > 0
      ? roundTenths((totalInPocket * 100) / totalVoiced)
      : roundTenths(run.accuracy_pct ?? 0);

  const delta = previousBestPct !== null ? roundTenths(accuracy - previousBestPct) : null;
  const isNewPb =
    previousBestPct !== null ? accuracy > previousBestPct : totalVoiced > 0 || accuracy > 0;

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
  let summaryLine = `${accInt}% (First recorded run)`;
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
    display_text: `0 parts rehearsed for ${serviceLabel} · S 0 · A 0 · T 0 · B 0`,
  };
}

/**
 * Deep client state & API module owning anonymous localStorage persistence,
 * account session/OTP/OAuth sync, anonymous run claiming, and song/run APIs.
 */
export class ClientSession {
  private readonly storage: Storage;
  private readonly fetchFn: typeof fetch;
  private readonly baseUrl: string;
  private readonly listeners = new Set<() => void>();

  private anonClientId: string;
  private preferredPart: PartName;
  private user: UserProfile | null = null;
  private authenticated = false;
  private personalBests: Record<string, number> = {};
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
    this.prefs = {
      ...DEFAULT_PREFS,
      ...this.readJson<Partial<StagePreferences>>(STORAGE_KEYS.stagePrefs, {}),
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
      historyRuns: [...this.historyRuns],
      anonRunsCount: this.anonRuns.length,
      prefs: { ...this.prefs },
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

  getPrefs(): StagePreferences {
    return { ...this.prefs };
  }

  updatePrefs(patch: Partial<StagePreferences>): StagePreferences {
    this.prefs = { ...this.prefs, ...patch };
    this.safeSetItem(STORAGE_KEYS.stagePrefs, JSON.stringify(this.prefs));
    this.notify();
    return { ...this.prefs };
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

  async searchArchive(query: string): Promise<SongsSearchResponse> {
    const qs = query.trim() ? `?q=${encodeURIComponent(query.trim())}` : "";
    return this.requestJson<SongsSearchResponse>(`/api/songs${qs}`);
  }

  async loadSong(slug: string): Promise<SongDetailResponse> {
    return this.requestJson<SongDetailResponse>(`/api/songs/${encodeURIComponent(slug)}`);
  }

  async loadMe(): Promise<MeResponse> {
    const res = await this.requestJson<MeResponse>("/api/me");
    this.authenticated = Boolean(res.authenticated && res.user);
    this.user = res.user;
    this.historyRuns = res.runs ?? [];

    if (res.personal_bests) {
      for (const pb of res.personal_bests) {
        const key = bestKey(pb.song_slug, pb.part);
        const current = this.personalBests[key];
        if (current === undefined || pb.best_accuracy_pct > current) {
          this.personalBests[key] = pb.best_accuracy_pct;
        }
      }
      this.safeSetItem(STORAGE_KEYS.personalBests, JSON.stringify(this.personalBests));
    }

    if (this.authenticated && res.user?.preferred_part && isPartName(res.user.preferred_part)) {
      this.preferredPart = res.user.preferred_part;
      this.safeSetItem(STORAGE_KEYS.preferredPart, this.preferredPart);
    }

    if (this.authenticated && this.anonRuns.length > 0) {
      await this.claimAnonymousRuns();
      const refreshed = await this.requestJson<MeResponse>("/api/me");
      this.historyRuns = refreshed.runs ?? this.historyRuns;
      if (refreshed.personal_bests) {
        for (const pb of refreshed.personal_bests) {
          const key = bestKey(pb.song_slug, pb.part);
          const current = this.personalBests[key];
          if (current === undefined || pb.best_accuracy_pct > current) {
            this.personalBests[key] = pb.best_accuracy_pct;
          }
        }
        this.safeSetItem(STORAGE_KEYS.personalBests, JSON.stringify(this.personalBests));
      }
    }

    this.notify();
    return res;
  }

  async submitRun(
    run: PracticeRunInput,
    phrases: readonly Phrase[],
    serviceSlug?: string | null,
  ): Promise<RecapSummary> {
    const prevBest = this.getPersonalBest(run.song_slug, run.part);
    const localRecap = computeLocalRecap(run, phrases, prevBest);
    const clientRunId = generateClientUuid();
    const completedAt = run.completed_at ?? new Date().toISOString();

    const storedRun: StoredAnonRun = {
      ...run,
      completed_at: completedAt,
      client_run_id: clientRunId,
    };

    if (localRecap.mic_enabled && (prevBest === null || localRecap.accuracy_pct > prevBest)) {
      this.personalBests[bestKey(run.song_slug, run.part)] = localRecap.accuracy_pct;
      this.safeSetItem(STORAGE_KEYS.personalBests, JSON.stringify(this.personalBests));
    }

    let finalRecap = localRecap;
    let syncedToServer = false;

    try {
      const payload = {
        ...run,
        completed_at: completedAt,
        anon_client_id: this.anonClientId,
        service_slug: serviceSlug ?? undefined,
        client_run_id: clientRunId,
      };
      const serverResp = await this.requestJson<SubmitRunResponse>("/api/runs", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      if (serverResp.recap) {
        finalRecap = serverResp.recap;
        if (finalRecap.mic_enabled && (prevBest === null || finalRecap.accuracy_pct > prevBest)) {
          this.personalBests[bestKey(run.song_slug, run.part)] = finalRecap.accuracy_pct;
          this.safeSetItem(STORAGE_KEYS.personalBests, JSON.stringify(this.personalBests));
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
          phrase_scores: finalRecap.phrase_scores,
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

  async claimAnonymousRuns(): Promise<ClaimResponse> {
    const res = await this.requestJson<ClaimResponse>("/api/me/claim", {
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

  async startEmailOtp(email: string): Promise<EmailStartResponse> {
    return this.requestJson<EmailStartResponse>("/api/auth/email/start", {
      method: "POST",
      body: JSON.stringify({ email: email.trim() }),
    });
  }

  async verifyEmailOtp(email: string, code: string): Promise<EmailVerifyResponse> {
    const res = await this.requestJson<EmailVerifyResponse>("/api/auth/email/verify", {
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
      if (this.anonRuns.length > 0) {
        await this.claimAnonymousRuns().catch(() => undefined);
      }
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
