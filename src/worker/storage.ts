import {
  type BamlRuntime,
  isPartName,
  PART_NAMES,
  PartName,
  type PartPracticeCount,
  type PhraseScore,
  type PracticeRunInput,
  type PublishPayload,
  type ScaleMode,
  type ServiceSet,
  type ServiceSetSong,
  type SongScore,
  type SongSummary,
  type ValidationReport,
} from "../shared/baml.js";
import { bamlWorker } from "../shared/baml-worker.js";
import {
  type HealthResponse,
  type HomeResponse,
  HttpError,
  type PublishResponse,
  type RecordRunResponse,
  type RunSubmissionBody,
  type SongDetailResponse,
  type SongSearchResponse,
  ValidationFailedError,
} from "./contracts.js";

const R2_CACHE_ORIGIN = "https://cache.choir-dio.internal";
const SONG_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

interface SongRow {
  id?: number;
  slug: string;
  title: string;
  tune_name: string | null;
  composer: string | null;
  key_tonic_pc: number;
  mode: string;
  default_bpm: number;
  is_strophic: number;
  has_lyrics: number;
  lyrics_enabled: number;
  verse_count: number;
  phrase_count: number;
  r2_key: string;
  version: number;
  updated_at?: string;
}

interface HomeSetRow {
  service_set_id: number;
  service_slug: string;
  service_label: string;
  service_date: string;
  is_current: number;
  sort_order: number | null;
  liturgical_role: string | null;
  song_slug: string | null;
  title: string | null;
  tune_name: string | null;
  composer: string | null;
  key_tonic_pc: number | null;
  mode: string | null;
  default_bpm: number | null;
  is_strophic: number | null;
  has_lyrics: number | null;
  lyrics_enabled: number | null;
  verse_count: number | null;
  phrase_count: number | null;
  r2_key: string | null;
  version: number | null;
}

interface PulseRow {
  part: string;
  practice_count: number;
}

interface RunLookupRow {
  song_id: number;
  r2_key: string;
  previous_best_pct: number | null;
}

interface RunInsertRow {
  id: number;
  completed_at: string;
}

export interface SongDetailResult {
  notModified: boolean;
  etag: string;
  detail?: SongDetailResponse;
}

export interface SampleAssetResult {
  notModified: boolean;
  etag: string | null;
  contentType: string;
  cacheControl: string;
  body?: ReadableStream | null;
}

export interface ChoirRepositoryDeps {
  db: D1Database;
  bucket: R2Bucket;
  cache?: Cache;
  baml?: BamlRuntime;
}

function mapSongRowToSummary(row: SongRow): SongSummary {
  const lyricsEnabled = Boolean(row.lyrics_enabled);
  return {
    slug: row.slug,
    title: row.title,
    tune_name: row.tune_name,
    composer: row.composer,
    key_tonic_pc: row.key_tonic_pc,
    mode: row.mode as ScaleMode,
    default_bpm: row.default_bpm,
    is_strophic: Boolean(row.is_strophic),
    has_lyrics: lyricsEnabled && Boolean(row.has_lyrics),
    verse_count: lyricsEnabled ? row.verse_count : 0,
    phrase_count: row.phrase_count,
    r2_key: row.r2_key,
    version: row.version,
  };
}

function mapHomeRowToSummary(row: HomeSetRow): SongSummary | null {
  if (
    row.song_slug === null ||
    row.title === null ||
    row.key_tonic_pc === null ||
    row.mode === null ||
    row.default_bpm === null
  ) {
    return null;
  }
  const lyricsEnabled = Boolean(row.lyrics_enabled ?? 1);
  return {
    slug: row.song_slug,
    title: row.title,
    tune_name: row.tune_name,
    composer: row.composer,
    key_tonic_pc: row.key_tonic_pc,
    mode: row.mode as ScaleMode,
    default_bpm: row.default_bpm,
    is_strophic: Boolean(row.is_strophic ?? 1),
    has_lyrics: lyricsEnabled && Boolean(row.has_lyrics ?? 0),
    verse_count: lyricsEnabled ? (row.verse_count ?? 0) : 0,
    phrase_count: row.phrase_count ?? 0,
    r2_key: row.r2_key,
    version: row.version ?? 1,
  };
}

export function matchesIfNoneMatch(header: string | null | undefined, etag: string): boolean {
  if (!header) return false;
  const trimmed = header.trim();
  if (trimmed === "*") return true;
  const normalizedTarget = etag.replace(/^W\//, "");
  return trimmed
    .split(",")
    .map((part) => part.trim().replace(/^W\//, ""))
    .includes(normalizedTarget);
}

function zeroPartCounts(): PartPracticeCount[] {
  return PART_NAMES.map((part) => ({ part, count: 0 }));
}

function sanitizePhraseScores(raw: unknown): PhraseScore[] {
  if (!Array.isArray(raw)) return [];
  const scores: PhraseScore[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") {
      throw new HttpError(400, "Invalid phrase_scores entry");
    }
    const ps = item as Record<string, unknown>;
    const phraseIndex = Number(ps.phrase_index);
    const accuracyPct = Number(ps.accuracy_pct);
    const voicedFrames = Number(ps.voiced_frames);
    const inPocketFrames = Number(ps.in_pocket_frames);
    const meanAbsCents = Number(ps.mean_abs_cents);
    if (
      !Number.isInteger(phraseIndex) ||
      phraseIndex < 0 ||
      !Number.isFinite(accuracyPct) ||
      !Number.isInteger(voicedFrames) ||
      voicedFrames < 0 ||
      !Number.isInteger(inPocketFrames) ||
      inPocketFrames < 0 ||
      !Number.isFinite(meanAbsCents)
    ) {
      throw new HttpError(400, "Invalid phrase_scores numeric fields");
    }
    scores.push({
      phrase_index: phraseIndex,
      section_name: typeof ps.section_name === "string" ? ps.section_name : null,
      accuracy_pct: accuracyPct,
      voiced_frames: voicedFrames,
      in_pocket_frames: inPocketFrames,
      mean_abs_cents: meanAbsCents,
    });
  }
  return scores;
}

function inferSampleContentType(key: string): { contentType: string; cacheControl: string } {
  const lower = key.toLowerCase();
  if (lower.endsWith(".json")) {
    return {
      contentType: "application/json; charset=utf-8",
      cacheControl: "public, max-age=300, stale-while-revalidate=3600",
    };
  }
  if (lower.endsWith(".m4a") || lower.endsWith(".mp4")) {
    return {
      contentType: "audio/mp4",
      cacheControl: "public, max-age=31536000, immutable",
    };
  }
  if (lower.endsWith(".opus") || lower.endsWith(".ogg")) {
    return {
      contentType: "audio/ogg",
      cacheControl: "public, max-age=31536000, immutable",
    };
  }
  return {
    contentType: "application/octet-stream",
    cacheControl: "public, max-age=3600",
  };
}

/**
 * Deep repository hiding Cloudflare D1 SQL, immutable versioned R2 Song JSON payloads,
 * Cache API (`caches.default`), and BAML WASM scoring/search/validation behind small domain methods.
 */
export class ChoirRepository {
  private readonly db: D1Database;
  private readonly bucket: R2Bucket;
  private readonly explicitCache?: Cache;
  private readonly baml: BamlRuntime;

  constructor(deps: ChoirRepositoryDeps) {
    this.db = deps.db;
    this.bucket = deps.bucket;
    this.explicitCache = deps.cache;
    this.baml = deps.baml ?? bamlWorker;
  }

  private resolveCache(): Cache | null {
    if (this.explicitCache) return this.explicitCache;
    try {
      const cacheStorage = (globalThis as { caches?: { default?: Cache } }).caches;
      return cacheStorage?.default ?? null;
    } catch {
      return null;
    }
  }

  private async readImmutableSongScore(r2Key: string): Promise<SongScore | null> {
    const cache = this.resolveCache();
    const cacheReq = new Request(`${R2_CACHE_ORIGIN}/${r2Key}`);

    if (cache) {
      const cached = await cache.match(cacheReq);
      if (cached) {
        return (await cached.json()) as SongScore;
      }
    }

    const obj = await this.bucket.get(r2Key);
    if (!obj) {
      return null;
    }
    const rawText = await obj.text();
    const score = JSON.parse(rawText) as SongScore;

    if (cache) {
      await cache.put(
        cacheReq,
        new Response(rawText, {
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "public, max-age=31536000, immutable",
          },
        }),
      );
    }

    return score;
  }

  async getHealth(): Promise<HealthResponse> {
    let dbOk = false;
    try {
      const row = await this.db.prepare("SELECT 1 AS ok").first<{ ok: number }>();
      dbOk = row?.ok === 1;
    } catch {
      dbOk = false;
    }

    let r2Ok = false;
    try {
      await this.bucket.head("__healthcheck__");
      r2Ok = true;
    } catch {
      r2Ok = false;
    }

    const pulse = await this.baml.aggregateHomePulse("health", "Health Check", [
      { part: PartName.Soprano, count: 1 },
      { part: PartName.Alto, count: 1 },
      { part: PartName.Tenor, count: 1 },
      { part: PartName.Bass, count: 1 },
    ]);
    const cents = this.baml.octaveEquivalentCentsDeltaSync(880, 69);

    return {
      ok: dbOk && r2Ok,
      baml_workerd: true,
      cents,
      pulse_text: pulse.display_text,
      db_ok: dbOk,
      r2_ok: r2Ok,
    };
  }

  async getHome(): Promise<HomeResponse> {
    const setStmt = this.db.prepare(`
      SELECT
        ss.id AS service_set_id,
        ss.slug AS service_slug,
        ss.label AS service_label,
        ss.service_date AS service_date,
        ss.is_current AS is_current,
        sss.sort_order AS sort_order,
        sss.liturgical_role AS liturgical_role,
        s.slug AS song_slug,
        s.title AS title,
        s.tune_name AS tune_name,
        s.composer AS composer,
        s.key_tonic_pc AS key_tonic_pc,
        s.mode AS mode,
        s.default_bpm AS default_bpm,
        s.is_strophic AS is_strophic,
        s.has_lyrics AS has_lyrics,
        s.lyrics_enabled AS lyrics_enabled,
        s.verse_count AS verse_count,
        s.phrase_count AS phrase_count,
        s.r2_key AS r2_key,
        s.version AS version
      FROM service_sets ss
      LEFT JOIN service_set_songs sss ON sss.service_set_id = ss.id
      LEFT JOIN songs s ON s.id = sss.song_id
      WHERE ss.id = (
        SELECT id FROM service_sets
        WHERE is_current = 1
        ORDER BY service_date DESC, id DESC
        LIMIT 1
      )
      ORDER BY sss.sort_order ASC
    `);

    const pulseStmt = this.db.prepare(`
      SELECT spc.part, spc.practice_count
      FROM service_pulse_cache spc
      WHERE spc.service_set_id = (
        SELECT id FROM service_sets
        WHERE is_current = 1
        ORDER BY service_date DESC, id DESC
        LIMIT 1
      )
    `);

    const results = await this.db.batch([setStmt, pulseStmt]);
    const setRows = (results[0]?.results ?? []) as HomeSetRow[];
    const pulseRows = (results[1]?.results ?? []) as PulseRow[];

    const firstRow = setRows[0];
    if (!firstRow) {
      const emptyPulse = await this.baml.aggregateHomePulse(
        "none",
        "This Sunday",
        zeroPartCounts(),
      );
      return {
        service_set: null,
        pulse: emptyPulse,
      };
    }

    const songs: ServiceSetSong[] = [];
    for (const row of setRows) {
      if (row.song_slug === null || row.sort_order === null || row.liturgical_role === null) {
        continue;
      }
      songs.push({
        song_slug: row.song_slug,
        sort_order: row.sort_order,
        liturgical_role: row.liturgical_role,
        song: mapHomeRowToSummary(row),
      });
    }

    const serviceSet: ServiceSet = {
      slug: firstRow.service_slug,
      label: firstRow.service_label,
      service_date: firstRow.service_date,
      is_current: Boolean(firstRow.is_current),
      songs,
    };

    const partCounts: PartPracticeCount[] = [];
    for (const row of pulseRows) {
      if (isPartName(row.part)) {
        partCounts.push({ part: row.part, count: row.practice_count });
      }
    }

    const pulse = await this.baml.aggregateHomePulse(serviceSet.slug, serviceSet.label, partCounts);

    return {
      service_set: serviceSet,
      pulse,
    };
  }

  async searchSongs(query: string): Promise<SongSearchResponse> {
    const trimmed = query.trim();
    const { results } = await this.db
      .prepare(`
        SELECT
          slug, title, tune_name, composer, key_tonic_pc, mode,
          default_bpm, is_strophic, has_lyrics, lyrics_enabled,
          verse_count, phrase_count, r2_key, version
        FROM songs
        ORDER BY title ASC
        LIMIT 500
      `)
      .all<SongRow>();

    const summaries = results.map(mapSongRowToSummary);
    const ranked = trimmed.length > 0 ? await this.baml.searchSongs(summaries, trimmed) : summaries;
    return {
      songs: ranked,
      query: trimmed,
    };
  }

  async getSongDetail(slug: string, ifNoneMatch?: string | null): Promise<SongDetailResult | null> {
    if (!slug.trim()) {
      throw new HttpError(400, "Song slug is required");
    }

    const row = await this.db
      .prepare(`
        SELECT
          slug, title, tune_name, composer, key_tonic_pc, mode,
          default_bpm, is_strophic, has_lyrics, lyrics_enabled,
          verse_count, phrase_count, r2_key, version
        FROM songs
        WHERE slug = ?
        LIMIT 1
      `)
      .bind(slug)
      .first<SongRow>();

    if (!row) {
      return null;
    }

    const etag = `"${row.slug}-v${row.version}-l${row.lyrics_enabled ? 1 : 0}"`;
    if (matchesIfNoneMatch(ifNoneMatch, etag)) {
      return { notModified: true, etag };
    }

    const rawScore = await this.readImmutableSongScore(row.r2_key);
    if (!rawScore) {
      return null;
    }

    const lyricsAllowed = Boolean(row.lyrics_enabled);
    const score: SongScore = lyricsAllowed
      ? rawScore
      : {
          ...rawScore,
          lyrics_enabled: false,
          verses: [],
          phrases: rawScore.phrases.map((phrase) => ({ ...phrase, caption: null })),
        };

    return {
      notModified: false,
      etag,
      detail: {
        song: mapSongRowToSummary(row),
        score,
      },
    };
  }

  async recordRun(
    body: RunSubmissionBody,
    userId: number | null,
    waitUntil: (promise: Promise<unknown>) => void,
  ): Promise<RecordRunResponse> {
    const songSlug = typeof body.song_slug === "string" ? body.song_slug.trim() : "";
    if (!songSlug) {
      throw new HttpError(400, "song_slug is required");
    }
    if (typeof body.part !== "string" || !isPartName(body.part)) {
      throw new HttpError(400, "part must be one of Soprano, Alto, Tenor, Bass");
    }
    if (typeof body.mic_enabled !== "boolean") {
      throw new HttpError(400, "mic_enabled must be a boolean");
    }
    const tempoScale = typeof body.tempo_scale === "number" ? body.tempo_scale : 1;
    if (!Number.isFinite(tempoScale) || tempoScale < 0.25 || tempoScale > 2.0) {
      throw new HttpError(400, "tempo_scale must be between 0.25 and 2.0");
    }

    const rawAnonId = typeof body.anon_client_id === "string" ? body.anon_client_id.trim() : "";
    const anonClientId = rawAnonId || (userId !== null ? `user:${userId}` : "");
    if (!anonClientId || anonClientId.length > 128) {
      throw new HttpError(400, "anon_client_id is required");
    }

    const phraseScores = body.mic_enabled ? sanitizePhraseScores(body.phrase_scores) : [];
    const accuracyPctInput =
      body.mic_enabled &&
      typeof body.accuracy_pct === "number" &&
      Number.isFinite(body.accuracy_pct)
        ? body.accuracy_pct
        : null;
    const weakestIdxInput =
      body.mic_enabled &&
      typeof body.weakest_phrase_idx === "number" &&
      Number.isInteger(body.weakest_phrase_idx)
        ? body.weakest_phrase_idx
        : null;
    const completedAtInput =
      typeof body.completed_at === "string" && body.completed_at.trim().length > 0
        ? body.completed_at.trim()
        : null;
    const clientRunId =
      typeof body.client_run_id === "string" && body.client_run_id.trim().length > 0
        ? body.client_run_id.trim().slice(0, 128)
        : null;

    // Query 1: Fetch song identity, R2 key, and previous personal best in a single indexed SQL statement.
    const lookupStmt =
      userId !== null
        ? this.db
            .prepare(`
              SELECT
                s.id AS song_id,
                s.r2_key AS r2_key,
                (
                  SELECT MAX(pr.accuracy_pct)
                  FROM practice_runs pr
                  WHERE pr.user_id = ?1
                    AND pr.song_id = s.id
                    AND pr.part = ?2
                    AND pr.mic_enabled = 1
                    AND pr.accuracy_pct IS NOT NULL
                ) AS previous_best_pct
              FROM songs s
              WHERE s.slug = ?3
              LIMIT 1
            `)
            .bind(userId, body.part, songSlug)
        : this.db
            .prepare(`
              SELECT
                s.id AS song_id,
                s.r2_key AS r2_key,
                (
                  SELECT MAX(pr.accuracy_pct)
                  FROM practice_runs pr
                  WHERE pr.anon_client_id = ?1
                    AND pr.song_id = s.id
                    AND pr.part = ?2
                    AND pr.mic_enabled = 1
                    AND pr.accuracy_pct IS NOT NULL
                ) AS previous_best_pct
              FROM songs s
              WHERE s.slug = ?3
              LIMIT 1
            `)
            .bind(anonClientId, body.part, songSlug);

    const lookup = await lookupStmt.first<RunLookupRow>();
    if (!lookup) {
      throw new HttpError(404, `Unknown song: ${songSlug}`);
    }

    const score = await this.readImmutableSongScore(lookup.r2_key);
    if (!score) {
      throw new HttpError(404, `Song score payload missing for: ${songSlug}`);
    }

    const runInput: PracticeRunInput = {
      song_slug: songSlug,
      part: body.part,
      mic_enabled: body.mic_enabled,
      accuracy_pct: accuracyPctInput,
      phrase_scores: phraseScores,
      weakest_phrase_idx: weakestIdxInput,
      tempo_scale: tempoScale,
      completed_at: completedAtInput,
    };

    const recap = await this.baml.computeRecap(
      runInput,
      score.phrases,
      lookup.previous_best_pct ?? null,
    );

    // Query 2: Persist run and return ID + timestamp.
    const inserted = await this.db
      .prepare(`
        INSERT INTO practice_runs (
          user_id, anon_client_id, song_id, part, mic_enabled,
          accuracy_pct, phrase_scores_json, weakest_phrase_idx, tempo_scale, completed_at, client_run_id
        ) VALUES (
          ?1, ?2, ?3, ?4, ?5,
          ?6, ?7, ?8, ?9, COALESCE(?10, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), ?11
        )
        RETURNING id, completed_at
      `)
      .bind(
        userId,
        anonClientId,
        lookup.song_id,
        recap.part,
        recap.mic_enabled ? 1 : 0,
        recap.mic_enabled ? recap.accuracy_pct : null,
        JSON.stringify(recap.phrase_scores),
        recap.weakest_phrase_idx ?? null,
        tempoScale,
        completedAtInput,
        clientRunId,
      )
      .first<RunInsertRow>();

    if (!inserted) {
      throw new HttpError(500, "Failed to persist practice run");
    }

    const serviceSlug =
      typeof body.service_slug === "string" && body.service_slug.trim().length > 0
        ? body.service_slug.trim()
        : null;

    const pulsePromise = (
      serviceSlug
        ? this.db
            .prepare(`
              INSERT INTO service_pulse_cache (service_set_id, part, practice_count, updated_at)
              SELECT ss.id, ?1, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
              FROM service_sets ss
              WHERE ss.slug = ?2
              ON CONFLICT(service_set_id, part) DO UPDATE SET
                practice_count = service_pulse_cache.practice_count + 1,
                updated_at = excluded.updated_at
            `)
            .bind(recap.part, serviceSlug)
            .run()
        : this.db
            .prepare(`
              INSERT INTO service_pulse_cache (service_set_id, part, practice_count, updated_at)
              SELECT ss.id, ?1, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
              FROM service_sets ss
              JOIN service_set_songs sss ON sss.service_set_id = ss.id
              WHERE ss.is_current = 1 AND sss.song_id = ?2
              ON CONFLICT(service_set_id, part) DO UPDATE SET
                practice_count = service_pulse_cache.practice_count + 1,
                updated_at = excluded.updated_at
            `)
            .bind(recap.part, lookup.song_id)
            .run()
    ).catch((err) => {
      console.error("[storage] failed to increment service_pulse_cache", err);
    });

    waitUntil(pulsePromise);

    return {
      run_id: inserted.id,
      completed_at: inserted.completed_at,
      recap,
    };
  }

  async publishService(payload: PublishPayload): Promise<PublishResponse> {
    const serviceSlug = typeof payload.service_slug === "string" ? payload.service_slug.trim() : "";
    const serviceLabel =
      typeof payload.service_label === "string" ? payload.service_label.trim() : "";
    const serviceDate = typeof payload.service_date === "string" ? payload.service_date.trim() : "";

    if (!SONG_SLUG_RE.test(serviceSlug)) {
      throw new HttpError(400, "service_slug must be lowercase kebab-case");
    }
    if (!serviceLabel) {
      throw new HttpError(400, "service_label is required");
    }
    if (!ISO_DATE_RE.test(serviceDate)) {
      throw new HttpError(400, "service_date must use YYYY-MM-DD format");
    }
    if (!Array.isArray(payload.songs) || !Array.isArray(payload.entries)) {
      throw new HttpError(400, "songs and entries arrays are required");
    }
    if (payload.songs.length === 0 && payload.entries.length === 0) {
      throw new HttpError(400, "PublishPayload must include at least one song or entry");
    }

    const payloadSlugs = new Set<string>();
    const failedSongs: Array<{ slug: string; report: ValidationReport }> = [];

    for (const song of payload.songs) {
      const slug = typeof song?.slug === "string" ? song.slug.trim() : "";
      if (!SONG_SLUG_RE.test(slug)) {
        throw new HttpError(400, `Invalid song slug in payload: "${slug}"`);
      }
      if (payloadSlugs.has(slug)) {
        throw new HttpError(400, `Duplicate song slug in payload: "${slug}"`);
      }
      payloadSlugs.add(slug);

      const report = await this.baml.validateSongScore(song);
      if (!report.is_valid) {
        failedSongs.push({ slug, report });
      }
    }

    if (failedSongs.length > 0) {
      throw new ValidationFailedError(failedSongs);
    }

    const allNeededSlugs = Array.from(
      new Set<string>([
        ...payload.songs.map((s) => s.slug.trim()),
        ...payload.entries.map((e) => (typeof e?.song_slug === "string" ? e.song_slug.trim() : "")),
      ]),
    ).filter((s) => s.length > 0);

    const existingVersionBySlug = new Map<string, number>();
    if (allNeededSlugs.length > 0) {
      const placeholders = allNeededSlugs.map(() => "?").join(", ");
      const existingRows = await this.db
        .prepare(`SELECT slug, version FROM songs WHERE slug IN (${placeholders})`)
        .bind(...allNeededSlugs)
        .all<{ slug: string; version: number }>();

      for (const row of existingRows.results) {
        existingVersionBySlug.set(row.slug, row.version);
      }
    }

    for (const entry of payload.entries) {
      const entrySlug = typeof entry?.song_slug === "string" ? entry.song_slug.trim() : "";
      if (!entrySlug || (!payloadSlugs.has(entrySlug) && !existingVersionBySlug.has(entrySlug))) {
        throw new HttpError(400, `Service entry references unknown song_slug: "${entrySlug}"`);
      }
      if (!Number.isInteger(entry.sort_order) || entry.sort_order < 0) {
        throw new HttpError(400, `Invalid sort_order for entry "${entrySlug}"`);
      }
      if (typeof entry.liturgical_role !== "string" || !entry.liturgical_role.trim()) {
        throw new HttpError(400, `liturgical_role is required for entry "${entrySlug}"`);
      }
    }

    const summaries: SongSummary[] = [];
    const stagedSongs: Array<{ song: SongScore; summary: SongSummary; r2Key: string }> = [];

    await Promise.all(
      payload.songs.map(async (song) => {
        const nextVersion = (existingVersionBySlug.get(song.slug) ?? 0) + 1;
        const r2Key = `songs/${song.slug}/v${nextVersion}.json`;
        await this.bucket.put(r2Key, JSON.stringify(song), {
          httpMetadata: {
            contentType: "application/json; charset=utf-8",
            cacheControl: "public, max-age=31536000, immutable",
          },
        });
        const summary = await this.baml.summarizeSong(song, { r2Key, version: nextVersion });
        stagedSongs.push({ song, summary, r2Key });
      }),
    );

    // Preserve deterministic order matching payload.songs
    const stagedBySlug = new Map(stagedSongs.map((item) => [item.song.slug, item]));
    for (const song of payload.songs) {
      const item = stagedBySlug.get(song.slug);
      if (item) {
        summaries.push(item.summary);
      }
    }

    const stmts: D1PreparedStatement[] = [];
    if (payload.make_current) {
      stmts.push(
        this.db.prepare(
          "UPDATE service_sets SET is_current = 0, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE is_current = 1",
        ),
      );
    }

    stmts.push(
      this.db
        .prepare(`
          INSERT INTO service_sets (slug, label, service_date, is_current, updated_at)
          VALUES (?1, ?2, ?3, ?4, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
          ON CONFLICT(slug) DO UPDATE SET
            label = excluded.label,
            service_date = excluded.service_date,
            is_current = excluded.is_current,
            updated_at = excluded.updated_at
        `)
        .bind(serviceSlug, serviceLabel, serviceDate, payload.make_current ? 1 : 0),
    );

    for (const song of payload.songs) {
      const staged = stagedBySlug.get(song.slug);
      if (!staged) continue;
      const { summary, r2Key } = staged;
      stmts.push(
        this.db
          .prepare(`
            INSERT INTO songs (
              slug, title, tune_name, composer, key_tonic_pc, mode, default_bpm,
              is_strophic, has_lyrics, lyrics_enabled, verse_count, phrase_count,
              r2_key, version, updated_at
            ) VALUES (
              ?1, ?2, ?3, ?4, ?5, ?6, ?7,
              ?8, ?9, ?10, ?11, ?12,
              ?13, ?14, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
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
              updated_at = excluded.updated_at
          `)
          .bind(
            summary.slug,
            summary.title,
            summary.tune_name ?? null,
            summary.composer ?? null,
            summary.key_tonic_pc,
            summary.mode,
            summary.default_bpm,
            summary.is_strophic ? 1 : 0,
            summary.has_lyrics ? 1 : 0,
            song.lyrics_enabled ? 1 : 0,
            summary.verse_count,
            summary.phrase_count,
            r2Key,
            summary.version,
          ),
      );
    }

    stmts.push(
      this.db
        .prepare(
          "DELETE FROM service_set_songs WHERE service_set_id = (SELECT id FROM service_sets WHERE slug = ?1)",
        )
        .bind(serviceSlug),
    );

    for (const entry of payload.entries) {
      stmts.push(
        this.db
          .prepare(`
            INSERT INTO service_set_songs (service_set_id, song_id, sort_order, liturgical_role)
            SELECT ss.id, s.id, ?1, ?2
            FROM service_sets ss
            JOIN songs s ON s.slug = ?3
            WHERE ss.slug = ?4
          `)
          .bind(
            entry.sort_order,
            entry.liturgical_role.trim(),
            entry.song_slug.trim(),
            serviceSlug,
          ),
      );
    }

    await this.db.batch(stmts);

    return {
      ok: true,
      service_slug: serviceSlug,
      songs_published: summaries,
      entry_count: payload.entries.length,
    };
  }

  async getSampleObject(
    pathname: string,
    ifNoneMatch?: string | null,
  ): Promise<SampleAssetResult | null> {
    const clean = pathname.replace(/^\/+/, "");
    if (!clean.startsWith("samples/") || clean.includes("..")) {
      return null;
    }

    const obj = await this.bucket.get(clean);
    if (!obj) {
      return null;
    }

    const etag = obj.httpEtag ?? null;
    const defaults = inferSampleContentType(clean);
    const contentType = obj.httpMetadata?.contentType ?? defaults.contentType;
    const cacheControl = obj.httpMetadata?.cacheControl ?? defaults.cacheControl;

    if (etag && matchesIfNoneMatch(ifNoneMatch, etag)) {
      return {
        notModified: true,
        etag,
        contentType,
        cacheControl,
      };
    }

    return {
      notModified: false,
      etag,
      contentType,
      cacheControl,
      body: obj.body,
    };
  }
}
