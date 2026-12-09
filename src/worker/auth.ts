import {
  type ClaimableRun,
  type ClaimRunsBody,
  type ClaimRunsResponse,
  type EmailOtpStartResponse,
  type EmailOtpVerifyResponse,
  isPartName,
  type MeResponse,
  type PartName,
  type PersonalBestRecord,
  type PhraseScore,
  type PracticeRunRecord,
  type UserProfile,
} from "../shared/baml.js";
import { MAX_TEMPO_SCALE, MIN_TEMPO_SCALE } from "../shared/player-contracts.js";
import { HttpError, type WorkerEnv } from "./contracts.js";

const SESSION_COOKIE_NAME = "choir_session";
const OAUTH_STATE_COOKIE_NAME = "choir_oauth_state";
const SESSION_TTL_SEC = 30 * 24 * 60 * 60;
const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const OTP_RATE_LIMIT_MAX = 3;
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

/**
 * Outbound transactional email seam with Resend REST and in-memory/console adapters.
 */
export interface EmailSender {
  send(message: EmailMessage): Promise<void>;
}

export type FetchLike = (
  input: Parameters<typeof fetch>[0],
  init?: Parameters<typeof fetch>[1],
) => Promise<Response>;

export class ResendEmailSender implements EmailSender {
  private readonly apiKey: string;
  private readonly from: string;
  private readonly fetchImpl: FetchLike;

  constructor(options: { apiKey: string; from?: string; fetchImpl?: FetchLike }) {
    this.apiKey = options.apiKey;
    this.from = options.from?.trim() || "Choirdio <noreply@send.surreal.so>";
    this.fetchImpl = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  }

  async send(message: EmailMessage): Promise<void> {
    const response = await this.fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: this.from,
        to: [message.to],
        subject: message.subject,
        text: message.text,
        html: message.html,
      }),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new HttpError(
        502,
        `Email delivery failed (${response.status}): ${detail.slice(0, 120)}`,
      );
    }
  }
}

export class MemoryConsoleEmailSender implements EmailSender {
  readonly sent: EmailMessage[] = [];

  async send(message: EmailMessage): Promise<void> {
    this.sent.push(message);
    if (this.sent.length > 100) {
      this.sent.shift();
    }
    console.info(
      `[choir-dio][dev-email] to=${message.to} subject="${message.subject}" ${message.text}`,
    );
  }
}

export function createDefaultEmailSender(
  env: Pick<WorkerEnv, "RESEND_API_KEY" | "EMAIL_FROM">,
  fetchImpl?: FetchLike,
): EmailSender {
  if (env.RESEND_API_KEY && env.RESEND_API_KEY.trim().length > 0) {
    return new ResendEmailSender({
      apiKey: env.RESEND_API_KEY.trim(),
      from: env.EMAIL_FROM,
      fetchImpl,
    });
  }
  return new MemoryConsoleEmailSender();
}

export interface ChoirAuthDeps {
  db: D1Database;
  emailSender?: EmailSender;
  oauthFetch?: FetchLike;
}

export interface EmailOtpVerifyResult {
  body: EmailOtpVerifyResponse;
  sessionCookie: string;
}

export interface GoogleOAuthStartResult {
  redirectUrl: string;
  stateCookie: string;
}

export interface GoogleOAuthCallbackResult {
  redirectTo: string;
  sessionCookie: string;
  clearOAuthCookie: string;
}

interface UserRow {
  id: number;
  email: string | null;
  google_sub?: string | null;
  display_name: string | null;
  preferred_part: string | null;
}

interface OtpRow {
  id: number;
  code_hash: string;
  expires_at: string;
  attempts: number;
  consumed_at: string | null;
}

interface MeRunRow {
  id: number;
  song_slug: string;
  song_title: string;
  part: string;
  mic_enabled: number;
  accuracy_pct: number | null;
  weakest_phrase_idx: number | null;
  tempo_scale: number;
  completed_at: string;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function toHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += (bytes[i] ?? 0).toString(16).padStart(2, "0");
  }
  return out;
}

async function sha256Bytes(value: string): Promise<Uint8Array> {
  const encoded = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", encoded);
  return new Uint8Array(digest);
}

async function sha256Hex(value: string): Promise<string> {
  return toHex(await sha256Bytes(value));
}

export async function constantTimeEqual(a: string, b: string): Promise<boolean> {
  const [digestA, digestB] = await Promise.all([sha256Bytes(a), sha256Bytes(b)]);
  let diff = 0;
  for (let i = 0; i < digestA.length; i++) {
    diff |= (digestA[i] ?? 0) ^ (digestB[i] ?? 0);
  }
  return diff === 0;
}

function randomBase64Url(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return toBase64Url(bytes);
}

function randomHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return toHex(bytes);
}

function randomSixDigitOtp(): string {
  const buf = new Uint32Array(1);
  const limit = 4_294_000_000;
  while (true) {
    crypto.getRandomValues(buf);
    const val = buf[0] ?? 0;
    if (val < limit) {
      return String(val % 1_000_000).padStart(6, "0");
    }
  }
}

function parseCookies(header: string | null): Map<string, string> {
  const map = new Map<string, string>();
  if (!header) return map;
  for (const part of header.split(";")) {
    const eqIdx = part.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const rawVal = part.slice(eqIdx + 1).trim();
    if (!key) continue;
    try {
      map.set(key, decodeURIComponent(rawVal));
    } catch {
      map.set(key, rawVal);
    }
  }
  return map;
}

function formatCookie(name: string, value: string, maxAgeSec: number): string {
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSec}`;
}

function isLocalDevHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return (
    lower === "127.0.0.1" ||
    lower === "localhost" ||
    lower === "::1" ||
    lower === "[::1]" ||
    lower.endsWith(".test")
  );
}

function sanitizeRedirectPath(raw: string | null | undefined): string {
  if (!raw) return "/";
  const trimmed = raw.trim();
  if (trimmed.startsWith("/") && !trimmed.startsWith("//") && !trimmed.startsWith("/\\")) {
    return trimmed;
  }
  return "/";
}

function mapUserRow(row: UserRow): UserProfile {
  return {
    id: row.id,
    email: row.email,
    display_name: row.display_name,
    preferred_part:
      row.preferred_part && isPartName(row.preferred_part) ? row.preferred_part : null,
  };
}

function normalizeEmail(raw: unknown): string {
  const email = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) {
    throw new HttpError(400, "Valid email address is required");
  }
  return email;
}

function computeAccuracyFromPhraseScores(phraseScores: PhraseScore[]): number {
  let totalVoiced = 0;
  let totalInPocket = 0;
  for (const ps of phraseScores) {
    totalVoiced += ps.voiced_frames;
    totalInPocket += ps.in_pocket_frames;
  }
  if (totalVoiced <= 0) return 0;
  return Math.round((totalInPocket * 1000) / totalVoiced) / 10;
}

/**
 * Deep authentication and account module implementing native Google OAuth 2.0 PKCE,
 * salted SHA-256 Email OTP with rate limits & attempt caps, HttpOnly D1 sessions,
 * and idempotent localStorage practice-run claiming.
 */
export class ChoirAuth {
  private readonly db: D1Database;
  private readonly emailSender?: EmailSender;
  private readonly oauthFetch: FetchLike;

  constructor(deps: ChoirAuthDeps) {
    this.db = deps.db;
    this.emailSender = deps.emailSender;
    this.oauthFetch = deps.oauthFetch ?? ((input, init) => globalThis.fetch(input, init));
  }

  private getEmailSender(env: WorkerEnv): EmailSender {
    return this.emailSender ?? createDefaultEmailSender(env, this.oauthFetch);
  }

  async requireAdminToken(request: Request, env: WorkerEnv): Promise<void> {
    const expected = env.ADMIN_PUBLISH_TOKEN?.trim();
    if (!expected) {
      throw new HttpError(503, "ADMIN_PUBLISH_TOKEN is not configured");
    }
    const authHeader = request.headers.get("Authorization") ?? "";
    if (!authHeader.startsWith("Bearer ")) {
      throw new HttpError(401, "Missing Bearer authorization token");
    }
    const provided = authHeader.slice("Bearer ".length).trim();
    if (!provided || !(await constantTimeEqual(provided, expected))) {
      throw new HttpError(401, "Invalid publish authorization token");
    }
  }

  async resolveSessionUser(request: Request): Promise<UserProfile | null> {
    const cookies = parseCookies(request.headers.get("Cookie"));
    const rawToken = cookies.get(SESSION_COOKIE_NAME);
    if (!rawToken) {
      return null;
    }

    const tokenHash = await sha256Hex(rawToken);
    const nowIso = new Date().toISOString();
    const row = await this.db
      .prepare(`
        SELECT u.id, u.email, u.display_name, u.preferred_part
        FROM sessions s
        JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = ?1 AND s.expires_at > ?2
        LIMIT 1
      `)
      .bind(tokenHash, nowIso)
      .first<UserRow>();

    return row ? mapUserRow(row) : null;
  }

  private buildMeResponse(user: UserProfile, results: MeRunRow[]): MeResponse {
    const runs: PracticeRunRecord[] = [];
    const bestMap = new Map<string, PersonalBestRecord>();

    for (const row of results) {
      if (!isPartName(row.part)) continue;
      if (runs.length < 50) {
        runs.push({
          id: row.id,
          song_slug: row.song_slug,
          song_title: row.song_title,
          part: row.part,
          mic_enabled: Boolean(row.mic_enabled),
          accuracy_pct: row.accuracy_pct,
          weakest_phrase_idx: row.weakest_phrase_idx,
          tempo_scale: row.tempo_scale,
          completed_at: row.completed_at,
        });
      }

      if (row.mic_enabled === 1 && row.accuracy_pct !== null) {
        const key = `${row.song_slug}::${row.part}`;
        const existing = bestMap.get(key);
        if (!existing) {
          bestMap.set(key, {
            song_slug: row.song_slug,
            part: row.part,
            best_accuracy_pct: row.accuracy_pct,
            run_count: 1,
            last_completed_at: row.completed_at,
          });
        } else {
          existing.run_count += 1;
          if (row.accuracy_pct > existing.best_accuracy_pct) {
            existing.best_accuracy_pct = row.accuracy_pct;
          }
        }
      }
    }

    return {
      authenticated: true,
      user,
      runs,
      personal_bests: Array.from(bestMap.values()),
    };
  }

  async getMeForRequest(request: Request): Promise<MeResponse> {
    const cookies = parseCookies(request.headers.get("Cookie"));
    const rawToken = cookies.get(SESSION_COOKIE_NAME);
    if (!rawToken) {
      return {
        authenticated: false,
        user: null,
        runs: [],
        personal_bests: [],
      };
    }

    const tokenHash = await sha256Hex(rawToken);
    const nowIso = new Date().toISOString();

    const userStmt = this.db
      .prepare(`
        SELECT u.id, u.email, u.display_name, u.preferred_part
        FROM sessions s
        JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = ?1 AND s.expires_at > ?2
        LIMIT 1
      `)
      .bind(tokenHash, nowIso);

    const runsStmt = this.db
      .prepare(`
        SELECT
          pr.id,
          s.slug AS song_slug,
          s.title AS song_title,
          pr.part,
          pr.mic_enabled,
          pr.accuracy_pct,
          pr.weakest_phrase_idx,
          pr.tempo_scale,
          pr.completed_at
        FROM practice_runs pr
        JOIN songs s ON s.id = pr.song_id
        WHERE pr.user_id = (
          SELECT user_id FROM sessions
          WHERE token_hash = ?1 AND expires_at > ?2
          LIMIT 1
        )
        ORDER BY pr.completed_at DESC, pr.id DESC
        LIMIT 200
      `)
      .bind(tokenHash, nowIso);

    const [userRes, runsRes] = await this.db.batch([userStmt, runsStmt]);
    const userRow = (userRes?.results?.[0] ?? null) as UserRow | null;
    if (!userRow) {
      return {
        authenticated: false,
        user: null,
        runs: [],
        personal_bests: [],
      };
    }

    const user = mapUserRow(userRow);
    const runRows = (runsRes?.results ?? []) as MeRunRow[];
    return this.buildMeResponse(user, runRows);
  }

  async updateMe(
    user: UserProfile,
    body: { preferred_part?: unknown; display_name?: unknown },
  ): Promise<{ user: UserProfile }> {
    let preferredPart: PartName | null | undefined;
    if (body.preferred_part !== undefined) {
      if (body.preferred_part === null) {
        preferredPart = null;
      } else if (typeof body.preferred_part === "string" && isPartName(body.preferred_part)) {
        preferredPart = body.preferred_part;
      } else {
        throw new HttpError(400, "preferred_part must be Soprano, Alto, Tenor, Bass, or null");
      }
    }

    let displayName: string | null | undefined;
    if (body.display_name !== undefined) {
      if (body.display_name === null) {
        displayName = null;
      } else if (typeof body.display_name === "string") {
        const trimmed = body.display_name.trim();
        if (trimmed.length > 80) {
          throw new HttpError(400, "display_name must be <= 80 characters");
        }
        displayName = trimmed.length > 0 ? trimmed : null;
      } else {
        throw new HttpError(400, "display_name must be a string or null");
      }
    }

    const nextPart = preferredPart !== undefined ? preferredPart : user.preferred_part;
    const nextName = displayName !== undefined ? displayName : user.display_name;

    const updated = await this.db
      .prepare(`
        UPDATE users
        SET preferred_part = ?1,
            display_name = ?2,
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE id = ?3
        RETURNING id, email, display_name, preferred_part
      `)
      .bind(nextPart, nextName, user.id)
      .first<UserRow>();

    if (!updated) {
      throw new HttpError(404, "User not found");
    }

    return { user: mapUserRow(updated) };
  }

  async claimRuns(user: UserProfile, body: ClaimRunsBody): Promise<ClaimRunsResponse> {
    const anonClientId = typeof body.anon_client_id === "string" ? body.anon_client_id.trim() : "";
    if (!anonClientId || anonClientId.length > 128) {
      throw new HttpError(400, "anon_client_id is required");
    }

    const runsToImport: ClaimableRun[] = Array.isArray(body.runs) ? body.runs : [];
    if (runsToImport.length > 100) {
      throw new HttpError(400, "Cannot claim more than 100 local runs per request");
    }

    let preferredPartUpdate: PartName | null = null;
    if (body.preferred_part !== undefined && body.preferred_part !== null) {
      if (typeof body.preferred_part !== "string" || !isPartName(body.preferred_part)) {
        throw new HttpError(400, "preferred_part must be Soprano, Alto, Tenor, Bass, or null");
      }
      preferredPartUpdate = body.preferred_part;
    }

    const stmts: D1PreparedStatement[] = [];
    stmts.push(
      this.db
        .prepare(
          "UPDATE practice_runs SET user_id = ?1 WHERE anon_client_id = ?2 AND user_id IS NULL",
        )
        .bind(user.id, anonClientId),
    );

    const importStmtStartIdx = 1;
    let importCountStmts = 0;

    for (const run of runsToImport) {
      const songSlug = typeof run?.song_slug === "string" ? run.song_slug.trim() : "";
      if (!songSlug || typeof run.part !== "string" || !isPartName(run.part)) {
        throw new HttpError(400, "Each claimed run must specify valid song_slug and part");
      }
      const micEnabled = Boolean(run.mic_enabled);
      const tempoScale =
        typeof run.tempo_scale === "number" && Number.isFinite(run.tempo_scale)
          ? Math.min(MAX_TEMPO_SCALE, Math.max(MIN_TEMPO_SCALE, run.tempo_scale))
          : 1.0;
      const phraseScores = Array.isArray(run.phrase_scores) ? run.phrase_scores : [];
      const accuracyPct = micEnabled
        ? typeof run.accuracy_pct === "number" && Number.isFinite(run.accuracy_pct)
          ? run.accuracy_pct
          : computeAccuracyFromPhraseScores(phraseScores)
        : null;
      const weakestIdx =
        micEnabled &&
        typeof run.weakest_phrase_idx === "number" &&
        Number.isInteger(run.weakest_phrase_idx)
          ? run.weakest_phrase_idx
          : null;
      const completedAt =
        typeof run.completed_at === "string" && run.completed_at.trim().length > 0
          ? run.completed_at.trim()
          : null;
      const explicitClientRunId =
        typeof run.client_run_id === "string" && run.client_run_id.trim().length > 0
          ? run.client_run_id.trim().slice(0, 128)
          : null;
      const clientRunId =
        explicitClientRunId ??
        (completedAt ? `claim:${songSlug}:${run.part}:${completedAt}`.slice(0, 128) : null);

      stmts.push(
        this.db
          .prepare(`
            INSERT INTO practice_runs (
              user_id, anon_client_id, song_id, part, mic_enabled,
              accuracy_pct, phrase_scores_json, weakest_phrase_idx, tempo_scale, completed_at, client_run_id
            )
            SELECT
              ?1, ?2, s.id, ?3, ?4,
              ?5, ?6, ?7, ?8, COALESCE(?9, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), ?10
            FROM songs s
            WHERE s.slug = ?11
              AND (?9 IS NULL OR NOT EXISTS (
                SELECT 1 FROM practice_runs existing
                WHERE existing.anon_client_id = ?2
                  AND existing.song_id = s.id
                  AND existing.part = ?3
                  AND existing.completed_at = ?9
              ))
            ON CONFLICT(anon_client_id, client_run_id) WHERE client_run_id IS NOT NULL DO NOTHING
          `)
          .bind(
            user.id,
            anonClientId,
            run.part,
            micEnabled ? 1 : 0,
            accuracyPct,
            JSON.stringify(phraseScores),
            weakestIdx,
            tempoScale,
            completedAt,
            clientRunId,
            songSlug,
          ),
      );
      importCountStmts += 1;
    }

    if (preferredPartUpdate && user.preferred_part === null) {
      stmts.push(
        this.db
          .prepare(`
            UPDATE users
            SET preferred_part = COALESCE(preferred_part, ?1),
                updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
            WHERE id = ?2
          `)
          .bind(preferredPartUpdate, user.id),
      );
    }

    const userSelectIdx = stmts.length;
    stmts.push(
      this.db
        .prepare("SELECT id, email, display_name, preferred_part FROM users WHERE id = ?1 LIMIT 1")
        .bind(user.id),
    );

    const results = await this.db.batch(stmts);
    const claimedCount = results[0]?.meta.changes ?? 0;

    let importedCount = 0;
    for (let i = importStmtStartIdx; i < importStmtStartIdx + importCountStmts; i++) {
      importedCount += results[i]?.meta.changes ?? 0;
    }

    const refreshedRow = (results[userSelectIdx]?.results?.[0] ?? null) as UserRow | null;
    const finalUser = refreshedRow ? mapUserRow(refreshedRow) : user;

    return {
      ok: true,
      claimed_count: claimedCount,
      imported_count: importedCount,
      user: finalUser,
    };
  }

  async startEmailOtp(
    body: { email?: unknown },
    requestUrl: string,
    env: WorkerEnv,
  ): Promise<EmailOtpStartResponse> {
    const email = normalizeEmail(body.email);
    const windowStartIso = new Date(Date.now() - OTP_TTL_MS).toISOString();

    const rateRow = await this.db
      .prepare(`
        SELECT COUNT(*) AS cnt
        FROM email_otps
        WHERE email = ?1 AND created_at >= ?2
      `)
      .bind(email, windowStartIso)
      .first<{ cnt: number }>();

    if ((rateRow?.cnt ?? 0) >= OTP_RATE_LIMIT_MAX) {
      throw new HttpError(
        429,
        "Too many verification codes requested. Please wait before retrying.",
        {
          headers: { "Retry-After": "60" },
        },
      );
    }

    const code = randomSixDigitOtp();
    const salt = randomHex(16);
    const digest = await sha256Hex(`${salt}:${email}:${code}`);
    const codeHash = `${salt}:${digest}`;
    const expiresAt = new Date(Date.now() + OTP_TTL_MS).toISOString();

    await this.db
      .prepare(`
        INSERT INTO email_otps (email, code_hash, expires_at)
        VALUES (?1, ?2, ?3)
      `)
      .bind(email, codeHash, expiresAt)
      .run();

    const sender = this.getEmailSender(env);
    await sender.send({
      to: email,
      subject: "Your Choirdio sign-in code",
      text: `Your Choirdio verification code is ${code}. It expires in 10 minutes.`,
    });

    const hostname = new URL(requestUrl).hostname;
    const allowDevCode =
      (!env.RESEND_API_KEY || env.RESEND_API_KEY.trim().length === 0) &&
      (env.ALLOW_DEV_OTP === "1" || isLocalDevHostname(hostname));

    return {
      ok: true,
      expires_in_sec: Math.floor(OTP_TTL_MS / 1000),
      ...(allowDevCode ? { dev_code: code } : {}),
    };
  }

  async verifyEmailOtp(body: {
    email?: unknown;
    code?: unknown;
    anon_client_id?: unknown;
  }): Promise<EmailOtpVerifyResult> {
    const email = normalizeEmail(body.email);
    const code = typeof body.code === "string" ? body.code.trim() : "";
    if (!/^\d{6}$/.test(code)) {
      throw new HttpError(400, "code must be a 6-digit number");
    }

    const otpRow = await this.db
      .prepare(`
        SELECT id, code_hash, expires_at, attempts, consumed_at
        FROM email_otps
        WHERE email = ?1
        ORDER BY created_at DESC, id DESC
        LIMIT 1
      `)
      .bind(email)
      .first<OtpRow>();

    if (!otpRow || otpRow.consumed_at !== null) {
      throw new HttpError(401, "No active verification code found. Please request a new code.");
    }

    const nowIso = new Date().toISOString();
    if (otpRow.expires_at <= nowIso) {
      throw new HttpError(401, "Verification code has expired. Please request a new code.");
    }
    if (otpRow.attempts >= OTP_MAX_ATTEMPTS) {
      throw new HttpError(429, "Too many incorrect attempts. Please request a new code.");
    }

    const [salt, expectedHex] = otpRow.code_hash.split(":");
    if (!salt || !expectedHex) {
      throw new HttpError(500, "Corrupted OTP state");
    }
    const actualHex = await sha256Hex(`${salt}:${email}:${code}`);
    const matches = await constantTimeEqual(actualHex, expectedHex);

    if (!matches) {
      await this.db
        .prepare("UPDATE email_otps SET attempts = attempts + 1 WHERE id = ?1")
        .bind(otpRow.id)
        .run();
      throw new HttpError(401, "Invalid verification code");
    }

    const consumeRes = await this.db
      .prepare(`
        UPDATE email_otps
        SET consumed_at = ?1, attempts = attempts + 1
        WHERE id = ?2 AND consumed_at IS NULL
      `)
      .bind(nowIso, otpRow.id)
      .run();

    if ((consumeRes.meta.changes ?? 0) !== 1) {
      throw new HttpError(401, "Verification code already used");
    }

    const rawSessionToken = randomBase64Url(32);
    const sessionTokenHash = await sha256Hex(rawSessionToken);
    const sessionExpiresAt = new Date(Date.now() + SESSION_TTL_SEC * 1000).toISOString();

    const anonClientId =
      typeof body.anon_client_id === "string" && body.anon_client_id.trim().length > 0
        ? body.anon_client_id.trim().slice(0, 128)
        : null;

    const batchStmts: D1PreparedStatement[] = [
      this.db
        .prepare(`
          INSERT INTO users (email)
          VALUES (?1)
          ON CONFLICT(email) DO UPDATE SET
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
          RETURNING id, email, display_name, preferred_part
        `)
        .bind(email),
      this.db
        .prepare(`
          INSERT INTO sessions (user_id, token_hash, expires_at)
          SELECT id, ?2, ?3 FROM users WHERE email = ?1
        `)
        .bind(email, sessionTokenHash, sessionExpiresAt),
    ];

    if (anonClientId) {
      batchStmts.push(
        this.db
          .prepare(`
            UPDATE practice_runs
            SET user_id = (SELECT id FROM users WHERE email = ?1)
            WHERE anon_client_id = ?2 AND user_id IS NULL
          `)
          .bind(email, anonClientId),
      );
    }

    const batchRes = await this.db.batch(batchStmts);
    const userRow = (batchRes[0]?.results?.[0] ?? null) as UserRow | null;
    if (!userRow) {
      throw new HttpError(500, "Failed to upsert user");
    }
    const claimedCount = anonClientId ? (batchRes[2]?.meta.changes ?? 0) : 0;

    return {
      body: {
        ok: true,
        user: mapUserRow(userRow),
        claimed_count: claimedCount,
      },
      sessionCookie: formatCookie(SESSION_COOKIE_NAME, rawSessionToken, SESSION_TTL_SEC),
    };
  }

  async startGoogleOAuth(requestUrl: string, env: WorkerEnv): Promise<GoogleOAuthStartResult> {
    const clientId = env.GOOGLE_CLIENT_ID?.trim();
    const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim();
    if (!clientId || !clientSecret) {
      throw new HttpError(503, "Google OAuth is not configured");
    }

    const url = new URL(requestUrl);
    const redirectTo = sanitizeRedirectPath(url.searchParams.get("redirect_to"));
    const redirectUri = env.GOOGLE_REDIRECT_URI?.trim() || `${url.origin}/api/auth/google/callback`;

    const state = randomBase64Url(24);
    const stateHash = await sha256Hex(state);
    const codeVerifier = randomBase64Url(32);
    const codeChallenge = toBase64Url(await sha256Bytes(codeVerifier));
    const expiresAt = new Date(Date.now() + OAUTH_STATE_TTL_MS).toISOString();

    await this.db
      .prepare(`
        INSERT INTO oauth_states (state_hash, code_verifier, redirect_to, expires_at)
        VALUES (?1, ?2, ?3, ?4)
      `)
      .bind(stateHash, codeVerifier, redirectTo, expiresAt)
      .run();

    const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    authUrl.searchParams.set("client_id", clientId);
    authUrl.searchParams.set("redirect_uri", redirectUri);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("scope", "openid email profile");
    authUrl.searchParams.set("state", state);
    authUrl.searchParams.set("code_challenge", codeChallenge);
    authUrl.searchParams.set("code_challenge_method", "S256");
    authUrl.searchParams.set("prompt", "select_account");

    return {
      redirectUrl: authUrl.toString(),
      stateCookie: formatCookie(
        OAUTH_STATE_COOKIE_NAME,
        state,
        Math.floor(OAUTH_STATE_TTL_MS / 1000),
      ),
    };
  }

  async completeGoogleOAuth(request: Request, env: WorkerEnv): Promise<GoogleOAuthCallbackResult> {
    const clientId = env.GOOGLE_CLIENT_ID?.trim();
    const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim();
    if (!clientId || !clientSecret) {
      throw new HttpError(503, "Google OAuth is not configured");
    }

    const url = new URL(request.url);
    const oauthError = url.searchParams.get("error");
    if (oauthError) {
      throw new HttpError(400, `Google OAuth denied: ${oauthError}`);
    }

    const code = url.searchParams.get("code")?.trim() ?? "";
    const state = url.searchParams.get("state")?.trim() ?? "";
    if (!code || !state) {
      throw new HttpError(400, "Missing OAuth code or state");
    }

    const cookies = parseCookies(request.headers.get("Cookie"));
    const cookieState = cookies.get(OAUTH_STATE_COOKIE_NAME);
    if (!cookieState || !(await constantTimeEqual(cookieState, state))) {
      throw new HttpError(400, "Invalid or missing OAuth state cookie");
    }

    const stateHash = await sha256Hex(state);
    const nowIso = new Date().toISOString();
    const stateRow = await this.db
      .prepare(`
        UPDATE oauth_states
        SET consumed_at = ?1
        WHERE state_hash = ?2 AND consumed_at IS NULL AND expires_at > ?1
        RETURNING code_verifier, redirect_to
      `)
      .bind(nowIso, stateHash)
      .first<{ code_verifier: string; redirect_to: string }>();

    if (!stateRow) {
      throw new HttpError(400, "OAuth state expired or already consumed");
    }

    const redirectUri = env.GOOGLE_REDIRECT_URI?.trim() || `${url.origin}/api/auth/google/callback`;
    const tokenRes = await this.oauthFetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: "authorization_code",
        code_verifier: stateRow.code_verifier,
      }).toString(),
    });

    if (!tokenRes.ok) {
      throw new HttpError(502, `Google token exchange failed (${tokenRes.status})`);
    }
    const tokenJson = (await tokenRes.json()) as { access_token?: string };
    if (!tokenJson.access_token) {
      throw new HttpError(502, "Google token response missing access_token");
    }

    const userinfoRes = await this.oauthFetch("https://openidconnect.googleapis.com/v1/userinfo", {
      headers: { Authorization: `Bearer ${tokenJson.access_token}` },
    });
    if (!userinfoRes.ok) {
      throw new HttpError(502, `Google userinfo fetch failed (${userinfoRes.status})`);
    }
    const profile = (await userinfoRes.json()) as {
      sub?: string;
      email?: string;
      email_verified?: boolean;
      name?: string;
    };

    const googleSub = typeof profile.sub === "string" ? profile.sub.trim() : "";
    const email = typeof profile.email === "string" ? profile.email.trim().toLowerCase() : "";
    if (!googleSub || !email || profile.email_verified !== true) {
      throw new HttpError(401, "Google account must have a verified email address");
    }
    const displayName =
      typeof profile.name === "string" && profile.name.trim().length > 0
        ? profile.name.trim().slice(0, 80)
        : null;

    const [bySubRes, byEmailRes] = await this.db.batch([
      this.db
        .prepare(`
          SELECT id, email, google_sub, display_name, preferred_part
          FROM users
          WHERE google_sub = ?1
          LIMIT 1
        `)
        .bind(googleSub),
      this.db
        .prepare(`
          SELECT id, email, google_sub, display_name, preferred_part
          FROM users
          WHERE email = ?1
          LIMIT 1
        `)
        .bind(email),
    ]);
    const existing = (bySubRes?.results?.[0] ?? byEmailRes?.results?.[0] ?? null) as UserRow | null;

    const rawSessionToken = randomBase64Url(32);
    const sessionTokenHash = await sha256Hex(rawSessionToken);
    const sessionExpiresAt = new Date(Date.now() + SESSION_TTL_SEC * 1000).toISOString();

    if (existing) {
      await this.db.batch([
        this.db
          .prepare(`
            UPDATE users
            SET google_sub = COALESCE(google_sub, ?1),
                email = COALESCE(email, ?2),
                display_name = COALESCE(display_name, ?3),
                updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
            WHERE id = ?4
          `)
          .bind(googleSub, email, displayName, existing.id),
        this.db
          .prepare("INSERT INTO sessions (user_id, token_hash, expires_at) VALUES (?1, ?2, ?3)")
          .bind(existing.id, sessionTokenHash, sessionExpiresAt),
      ]);
    } else {
      const created = await this.db
        .prepare(`
          INSERT INTO users (email, google_sub, display_name)
          VALUES (?1, ?2, ?3)
          RETURNING id
        `)
        .bind(email, googleSub, displayName)
        .first<{ id: number }>();

      if (!created) {
        throw new HttpError(500, "Failed to create Google user");
      }

      await this.db
        .prepare("INSERT INTO sessions (user_id, token_hash, expires_at) VALUES (?1, ?2, ?3)")
        .bind(created.id, sessionTokenHash, sessionExpiresAt)
        .run();
    }

    return {
      redirectTo: sanitizeRedirectPath(stateRow.redirect_to),
      sessionCookie: formatCookie(SESSION_COOKIE_NAME, rawSessionToken, SESSION_TTL_SEC),
      clearOAuthCookie: formatCookie(OAUTH_STATE_COOKIE_NAME, "", 0),
    };
  }

  async logout(request: Request): Promise<{ ok: true; clearSessionCookie: string }> {
    const cookies = parseCookies(request.headers.get("Cookie"));
    const rawToken = cookies.get(SESSION_COOKIE_NAME);
    if (rawToken) {
      const tokenHash = await sha256Hex(rawToken);
      await this.db.prepare("DELETE FROM sessions WHERE token_hash = ?1").bind(tokenHash).run();
    }
    return {
      ok: true,
      clearSessionCookie: formatCookie(SESSION_COOKIE_NAME, "", 0),
    };
  }
}
