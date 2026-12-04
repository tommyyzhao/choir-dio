import type {
  HomePulse,
  PartName,
  PracticeRunInput,
  RecapSummary,
  ServiceSet,
  SongScore,
  SongSummary,
  ValidationReport,
} from "../shared/baml.js";

export interface WorkerEnv {
  DB: D1Database;
  BUCKET: R2Bucket;
  ASSETS?: Fetcher;
  ADMIN_PUBLISH_TOKEN?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GOOGLE_REDIRECT_URI?: string;
  RESEND_API_KEY?: string;
  EMAIL_FROM?: string;
  ALLOW_DEV_OTP?: string;
}

export class HttpError extends Error {
  readonly status: number;
  readonly details?: Record<string, unknown>;
  readonly headers?: Record<string, string>;

  constructor(
    status: number,
    message: string,
    options?: {
      details?: Record<string, unknown>;
      headers?: Record<string, string>;
    },
  ) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.details = options?.details;
    this.headers = options?.headers;
  }
}

export class ValidationFailedError extends HttpError {
  readonly report: ValidationReport;
  readonly failedSongs: Array<{ slug: string; report: ValidationReport }>;

  constructor(failedSongs: Array<{ slug: string; report: ValidationReport }>) {
    const first = failedSongs[0]?.report ?? {
      is_valid: false,
      error_count: 1,
      warning_count: 0,
      measure_count: 0,
      issues: [],
    };
    const aggregatedIssues = failedSongs.flatMap((item) => item.report.issues);
    const totalErrors = failedSongs.reduce((sum, item) => sum + item.report.error_count, 0);
    const totalWarnings = failedSongs.reduce((sum, item) => sum + item.report.warning_count, 0);

    super(422, `Song validation failed for ${failedSongs.length} song(s)`, {
      details: {
        is_valid: false,
        error_count: totalErrors,
        warning_count: totalWarnings,
        measure_count: first.measure_count,
        issues: aggregatedIssues,
        failed_songs: failedSongs,
      },
    });
    this.name = "ValidationFailedError";
    this.report = {
      is_valid: false,
      error_count: totalErrors,
      warning_count: totalWarnings,
      measure_count: first.measure_count,
      issues: aggregatedIssues,
    };
    this.failedSongs = failedSongs;
  }
}

export interface HealthResponse {
  ok: boolean;
  baml_workerd: boolean;
  cents: number;
  pulse_text: string;
  db_ok: boolean;
  r2_ok: boolean;
}

export interface HomeResponse {
  service_set: ServiceSet | null;
  pulse: HomePulse;
}

export interface SongSearchResponse {
  songs: SongSummary[];
  query: string;
}

export interface SongDetailResponse {
  song: SongSummary;
  score: SongScore;
}

export interface RunSubmissionBody extends PracticeRunInput {
  anon_client_id?: string | null;
  service_slug?: string | null;
  client_run_id?: string | null;
}

export interface RecordRunResponse {
  run_id: number;
  completed_at: string;
  recap: RecapSummary;
}

export interface PublishResponse {
  ok: true;
  service_slug: string;
  songs_published: SongSummary[];
  entry_count: number;
}

export interface UserProfile {
  id: number;
  email: string | null;
  display_name: string | null;
  preferred_part: PartName | null;
}

export interface PracticeRunRecord {
  id: number;
  song_slug: string;
  song_title: string;
  part: PartName;
  mic_enabled: boolean;
  accuracy_pct: number | null;
  weakest_phrase_idx: number | null;
  tempo_scale: number;
  completed_at: string;
}

export interface PersonalBestRecord {
  song_slug: string;
  part: PartName;
  best_accuracy_pct: number;
  run_count: number;
  last_completed_at: string;
}

export interface MeResponse {
  authenticated: boolean;
  user: UserProfile | null;
  runs: PracticeRunRecord[];
  personal_bests: PersonalBestRecord[];
}

export interface ClaimableRun extends PracticeRunInput {
  client_run_id?: string | null;
}

export interface ClaimRunsBody {
  anon_client_id: string;
  runs?: ClaimableRun[];
  preferred_part?: PartName | null;
}

export interface ClaimRunsResponse {
  ok: true;
  claimed_count: number;
  imported_count: number;
  user: UserProfile;
}
