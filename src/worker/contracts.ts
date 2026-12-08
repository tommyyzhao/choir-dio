import type { SongSummary, ValidationReport } from "../shared/baml.js";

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
  BUILD_SHA?: string;
  SERVICE_TIMEZONE?: string;
  SERVICE_ROLLOVER_HOUR?: string;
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
  rev?: string;
}

export interface PublishResponse {
  ok: true;
  service_slug: string;
  songs_published: SongSummary[];
  entry_count: number;
}
