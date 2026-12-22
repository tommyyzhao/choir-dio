import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  PublishPayload,
  PublishServiceEntry,
  SongScore,
  ValidationReport,
} from "../../src/shared/baml.js";
import { bamlNode } from "../../src/shared/baml-node.js";
import { formatValidationIssue } from "./verify.js";
import {
  type CommandRunner,
  defaultCommandRunner,
  discoverIngestWorkspace,
  parseAndValidateText,
  slugify,
} from "./workspace.js";

export interface PublishOptions {
  dir: string;
  serviceLabel: string;
  serviceDate: string;
  slug?: string;
  makeCurrent?: boolean;
  workerUrl?: string;
  token?: string;
  local?: boolean;
  persistTo?: string;
}

export interface PublishDeps {
  localVersion?: number;
  fetchFn?: (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ) => Promise<Response>;
  runCommand?: CommandRunner;
  r2Bucket?: string;
  d1Binding?: string;
}

export interface PublishFailureDetail {
  file: string;
  slug: string | null;
  report: ValidationReport;
}

export class PublishValidationError extends Error {
  constructor(
    message: string,
    public readonly failures: PublishFailureDetail[],
  ) {
    super(message);
    this.name = "PublishValidationError";
  }
}

export interface PublishResult {
  mode: "remote" | "local";
  payload: PublishPayload;
  validatedCount: number;
  remoteResponse?: unknown;
  r2Keys?: string[];
  sql?: string;
}

const DEFAULT_R2_BUCKET = "choir-dio-assets";
const DEFAULT_D1_BINDING = "DB";

function assertValidIsoDate(dateStr: string): string {
  const trimmed = dateStr.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    throw new Error(`Invalid --date "${dateStr}"; expected YYYY-MM-DD.`);
  }
  const parsed = new Date(`${trimmed}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== trimmed) {
    throw new Error(`Invalid calendar date "${dateStr}".`);
  }
  return trimmed;
}

export function sqlLiteral(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) {
    return "NULL";
  }
  if (typeof value === "boolean") {
    return value ? "1" : "0";
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error(`Non-finite SQL number: ${value}`);
    }
    return String(value);
  }
  const sanitized = value.replaceAll("\0", "").replaceAll("'", "''");
  return `'${sanitized}'`;
}

export function buildLocalSeedSql(payload: PublishPayload, version = 1): string {
  const statements: string[] = [];

  if (payload.make_current) {
    statements.push(
      "UPDATE service_sets SET is_current = 0, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE is_current = 1;",
    );
  }

  statements.push(
    `INSERT INTO service_sets (slug, label, service_date, is_current)
VALUES (${sqlLiteral(payload.service_slug)}, ${sqlLiteral(payload.service_label)}, ${sqlLiteral(payload.service_date)}, ${sqlLiteral(payload.make_current)})
ON CONFLICT(slug) DO UPDATE SET
  label = excluded.label,
  service_date = excluded.service_date,
  is_current = CASE WHEN excluded.is_current = 1 THEN 1 ELSE service_sets.is_current END,
  updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now');`,
  );

  for (const score of payload.songs) {
    const r2Key = `songs/${score.slug}/v${version}.json`;
    const summary = bamlNode.summarizeSongSync(score, { r2Key, version });
    statements.push(
      `INSERT INTO songs (
  slug, title, tune_name, composer, key_tonic_pc, mode, default_bpm,
  is_strophic, has_lyrics, lyrics_enabled, verse_count, phrase_count, r2_key, version
)
VALUES (
  ${sqlLiteral(summary.slug)},
  ${sqlLiteral(summary.title)},
  ${sqlLiteral(summary.tune_name ?? null)},
  ${sqlLiteral(summary.composer ?? null)},
  ${sqlLiteral(summary.key_tonic_pc)},
  ${sqlLiteral(summary.mode)},
  ${sqlLiteral(summary.default_bpm)},
  ${sqlLiteral(summary.is_strophic)},
  ${sqlLiteral(summary.has_lyrics)},
  ${sqlLiteral(score.lyrics_enabled)},
  ${sqlLiteral(summary.verse_count)},
  ${sqlLiteral(summary.phrase_count)},
  ${sqlLiteral(r2Key)},
  ${sqlLiteral(version)}
)
ON CONFLICT(slug) DO UPDATE SET
  title = excluded.title,
  tune_name = excluded.tune_name,
  composer = excluded.composer,
  key_tonic_pc = excluded.key_tonic_pc,
  mode = excluded.mode,
  default_bpm = excluded.default_bpm,
  is_strophic = excluded.is_strophic,
  has_lyrics = excluded.has_lyrics,
  lyrics_enabled = excluded.lyrics_enabled,
  verse_count = excluded.verse_count,
  phrase_count = excluded.phrase_count,
  r2_key = excluded.r2_key,
  version = excluded.version,
  updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now');`,
    );
  }

  statements.push(
    `DELETE FROM service_set_songs
WHERE service_set_id = (SELECT id FROM service_sets WHERE slug = ${sqlLiteral(payload.service_slug)});`,
  );

  for (const entry of payload.entries) {
    statements.push(
      `INSERT INTO service_set_songs (service_set_id, song_id, sort_order, liturgical_role)
VALUES (
  (SELECT id FROM service_sets WHERE slug = ${sqlLiteral(payload.service_slug)}),
  (SELECT id FROM songs WHERE slug = ${sqlLiteral(entry.song_slug)}),
  ${sqlLiteral(entry.sort_order)},
  ${sqlLiteral(entry.liturgical_role)}
);`,
    );
  }

  return `${statements.join("\n\n")}\n`;
}

/**
 * Validates every song in a workspace via BAML and constructs a liturgical-order PublishPayload.
 */
export async function buildPublishPayload(
  options: Pick<PublishOptions, "dir" | "serviceLabel" | "serviceDate" | "slug" | "makeCurrent">,
): Promise<PublishPayload> {
  const serviceLabel = options.serviceLabel.trim();
  if (!serviceLabel) {
    throw new Error("--service <label> is required.");
  }
  const serviceDate = assertValidIsoDate(options.serviceDate);
  const serviceSlug = slugify(options.slug?.trim() || serviceLabel);

  const workspace = await discoverIngestWorkspace(options.dir, { allowRawText: false });
  if (workspace.songs.length === 0) {
    throw new Error(`No song JSON files found to publish in ${options.dir}`);
  }

  const songs: SongScore[] = [];
  const entries: PublishServiceEntry[] = [];
  const failures: PublishFailureDetail[] = [];
  const seenSlugs = new Set<string>();

  for (let idx = 0; idx < workspace.songs.length; idx += 1) {
    const file = workspace.songs[idx];
    if (!file) continue;

    const raw = await readFile(file.absPath, "utf8");
    let score: SongScore | null = null;
    let report: ValidationReport;

    try {
      const candidate = JSON.parse(raw) as SongScore;
      report = await bamlNode.validateSongScore(candidate);
      score = candidate;
    } catch {
      const parsed = await parseAndValidateText(raw);
      score = parsed.score;
      report = parsed.report;
    }

    if (!score || !report.is_valid || report.error_count > 0) {
      failures.push({
        file: file.relPath,
        slug: score?.slug ?? null,
        report,
      });
      continue;
    }

    if (seenSlugs.has(score.slug)) {
      throw new Error(`Duplicate song slug "${score.slug}" found in ${file.relPath}`);
    }
    seenSlugs.add(score.slug);

    songs.push(score);
    entries.push({
      song_slug: score.slug,
      sort_order: idx + 1,
      liturgical_role: file.manifestEntry?.liturgicalRole?.trim() || "Hymn",
    });
  }

  if (failures.length > 0) {
    const details = failures
      .map((failure) => {
        const lines = failure.report.issues
          .filter((i) => i.severity === "Error")
          .map((i) => `    ${formatValidationIssue(i, false)}`);
        return `  - ${failure.file}:\n${lines.join("\n")}`;
      })
      .join("\n");
    throw new PublishValidationError(
      `Refusing to publish: ${failures.length} song(s) failed BAML validation:\n${details}`,
      failures,
    );
  }

  return {
    service_slug: serviceSlug,
    service_label: serviceLabel,
    service_date: serviceDate,
    make_current: Boolean(options.makeCurrent),
    songs,
    entries,
  };
}

/** Singers only get songs that match a second reading of the printed page (see page-check.py). */
async function assertPagesChecked(dir: string, slugs: string[]): Promise<void> {
  const { songs } = await discoverIngestWorkspace(dir, { allowRawText: false });
  const report = JSON.parse(
    await readFile(join(dir, "page-check.json"), "utf8").catch(() => "{}"),
  ) as Record<string, { sha256: string; open: string[] }>;
  const problems: string[] = [];
  for (const [i, slug] of slugs.entries()) {
    const file = songs[i];
    const entry = report[slug];
    const sha =
      file &&
      createHash("sha256")
        .update(await readFile(file.absPath))
        .digest("hex");
    if (!entry || entry.sha256 !== sha)
      problems.push(`  - ${slug}: not checked since its last edit`);
    else problems.push(...entry.open.map((d) => `  - ${slug}: ${d}`));
  }
  if (problems.length > 0) {
    throw new Error(
      `Refusing to publish songs that do not match their printed page. Run: python3 tools/choir-ingest/page-check.py ${dir}\n${problems.join("\n")}`,
    );
  }
}

/**
 * Validates and publishes a Sunday ServiceSet remotely via Worker API or locally via Wrangler D1/R2.
 */
export async function publishService(
  options: PublishOptions,
  deps?: PublishDeps,
): Promise<PublishResult> {
  const isLocal = Boolean(options.local);
  const workerUrl = options.workerUrl?.trim();
  const token = options.token?.trim();

  if (!isLocal && (!workerUrl || !token)) {
    throw new Error(
      "Specify either `--local` OR both `--url <workerUrl>` and `--token <token>` to publish.",
    );
  }

  const payload = await buildPublishPayload(options);

  if (isLocal) {
    const runCommand = deps?.runCommand ?? defaultCommandRunner;
    const r2Bucket = deps?.r2Bucket ?? DEFAULT_R2_BUCKET;
    const d1Binding = deps?.d1Binding ?? DEFAULT_D1_BINDING;
    const persistArgs = options.persistTo ? ["--persist-to", options.persistTo] : [];

    const tempDir = await mkdtemp(join(tmpdir(), "choir-ingest-publish-"));
    try {
      const r2Keys: string[] = [];
      // Score URLs are cached for a year, so a local re-publish needs a new version too.
      const version = deps?.localVersion ?? Math.floor(Date.now() / 1000);
      for (const score of payload.songs) {
        const r2Key = `songs/${score.slug}/v${version}.json`;
        const jsonPath = join(tempDir, `${score.slug}.json`);
        await writeFile(jsonPath, `${JSON.stringify(score)}\n`, "utf8");

        const putResult = await runCommand("wrangler", [
          "r2",
          "object",
          "put",
          `${r2Bucket}/${r2Key}`,
          "--file",
          jsonPath,
          "--content-type",
          "application/json",
          "--local",
          ...persistArgs,
        ]);
        if (putResult.exitCode !== 0) {
          const detail =
            (putResult.stderr || putResult.stdout).trim() || `exit code ${putResult.exitCode}`;
          throw new Error(`wrangler r2 object put failed for ${r2Key}: ${detail}`);
        }
        r2Keys.push(r2Key);
      }

      const sql = buildLocalSeedSql(payload, version);
      const sqlPath = join(tempDir, "publish.sql");
      await writeFile(sqlPath, sql, "utf8");

      const d1Result = await runCommand("wrangler", [
        "d1",
        "execute",
        d1Binding,
        "--local",
        "--yes",
        "--file",
        sqlPath,
        ...persistArgs,
      ]);
      if (d1Result.exitCode !== 0) {
        const detail =
          (d1Result.stderr || d1Result.stdout).trim() || `exit code ${d1Result.exitCode}`;
        throw new Error(`wrangler d1 execute failed: ${detail}`);
      }

      return {
        mode: "local",
        payload,
        validatedCount: payload.songs.length,
        r2Keys,
        sql,
      };
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  }

  await assertPagesChecked(
    options.dir,
    payload.songs.map((s) => s.slug),
  );
  const fetchFn = deps?.fetchFn ?? fetch;
  const endpoint = `${(workerUrl ?? "").replace(/\/+$/, "")}/api/admin/publish`;
  const response = await fetchFn(endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });

  const text = await response.text();
  let parsedBody: unknown = text;
  try {
    parsedBody = text ? JSON.parse(text) : null;
  } catch {
    // Keep text response
  }

  if (!response.ok) {
    throw new Error(
      `Remote publish failed (HTTP ${response.status}): ${typeof parsedBody === "string" ? parsedBody : JSON.stringify(parsedBody)}`,
    );
  }

  return {
    mode: "remote",
    payload,
    validatedCount: payload.songs.length,
    remoteResponse: parsedBody,
  };
}
