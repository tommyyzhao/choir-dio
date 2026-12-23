/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { createExecutionContext, env, reset, SELF, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import ifYeLoveMeJson from "../../fixtures/if-ye-love-me.json";
import oComeJson from "../../fixtures/o-come-o-come-emmanuel.json";
import oldHundredthJson from "../../fixtures/old-hundredth.json";
import migration0001 from "../../migrations/0001_init.sql?raw";
import migration0002 from "../../migrations/0002_auth_and_indexes.sql?raw";
import migration0003 from "../../migrations/0003_optimize_indexes.sql?raw";
import migration0004 from "../../migrations/0004_service_date_rollover_index.sql?raw";
import {
  type HomeResponse,
  PartName,
  type PublishPayload,
  type RecordRunResponse,
  type SongDetailResponse,
  type SongScore,
  type SongSearchResponse,
} from "../../src/shared/baml.js";
import { createApp } from "../../src/worker/app.js";
import type { HealthResponse, PublishResponse, WorkerEnv } from "../../src/worker/contracts.js";
import { ACTIVE_SERVICE_SET_ID_SQL } from "../../src/worker/service-schedule.js";

const oComeScore = oComeJson as SongScore;
const oldHundredthScore = oldHundredthJson as SongScore;
const ifYeLoveMeScore = ifYeLoveMeJson as SongScore;

const ADMIN_TOKEN = "test-admin-publish-secret";
const baseBindings = env as unknown as WorkerEnv;

function splitSqlStatements(sql: string): string[] {
  const withoutComments = sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");

  const statements: string[] = [];
  let current = "";
  let inTriggerBlock = false;
  for (const rawLine of withoutComments.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    current = current ? `${current}\n${rawLine}` : rawLine;
    if (/\bCREATE\s+TRIGGER\b/i.test(current)) {
      inTriggerBlock = true;
    }
    if (inTriggerBlock) {
      if (/\bEND\s*;$/i.test(line)) {
        statements.push(current.trim().replace(/;$/, ""));
        current = "";
        inTriggerBlock = false;
      }
    } else if (line.endsWith(";")) {
      const stmt = current.trim().replace(/;$/, "").trim();
      if (stmt && !stmt.toUpperCase().startsWith("PRAGMA ")) {
        statements.push(stmt);
      }
      current = "";
    }
  }
  const trailing = current.trim().replace(/;$/, "").trim();
  if (trailing && !trailing.toUpperCase().startsWith("PRAGMA ")) {
    statements.push(trailing);
  }
  return statements;
}

async function applyAllMigrations(db: D1Database): Promise<void> {
  for (const rawSql of [migration0001, migration0002, migration0003, migration0004]) {
    const statements = splitSqlStatements(rawSql);
    await db.batch(statements.map((stmt) => db.prepare(stmt)));
  }
}

function makeTestEnv(overrides: Partial<WorkerEnv> = {}): WorkerEnv {
  return {
    ...baseBindings,
    ADMIN_PUBLISH_TOKEN: ADMIN_TOKEN,
    ...overrides,
  };
}

async function dispatch(
  app: ReturnType<typeof createApp>,
  request: Request,
  workerEnv: WorkerEnv = makeTestEnv(),
): Promise<Response> {
  const ctx = createExecutionContext();
  const res = await app.fetch(request, workerEnv, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

function makeSamplePublishPayload(makeCurrent = true): PublishPayload {
  return {
    service_slug: "advent-2",
    service_label: "Advent 2",
    service_date: "2026-12-06",
    make_current: makeCurrent,
    songs: [oComeScore, oldHundredthScore, ifYeLoveMeScore],
    entries: [
      { song_slug: oComeScore.slug, sort_order: 1, liturgical_role: "Procession" },
      { song_slug: oldHundredthScore.slug, sort_order: 2, liturgical_role: "Gradual" },
      { song_slug: ifYeLoveMeScore.slug, sort_order: 3, liturgical_role: "Offertory Anthem" },
    ],
  };
}

async function publishGoldenFixtureSet(
  app: ReturnType<typeof createApp>,
  workerEnv: WorkerEnv = makeTestEnv(),
): Promise<PublishResponse> {
  const res = await dispatch(
    app,
    new Request("https://choir-dio.test/api/admin/publish", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ADMIN_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(makeSamplePublishPayload()),
    }),
    workerEnv,
  );
  expect(res.status).toBe(200);
  return (await res.json()) as PublishResponse;
}

describe("Choir-Dio Worker Backend (D1 + R2 + Cache API + BAML WASM)", () => {
  beforeEach(async () => {
    await reset();
    await applyAllMigrations(baseBindings.DB);
  });

  it("handles SELF /api/health, empty /api/home, and JSON /api/* 404 cleanly", async () => {
    const healthRes = await SELF.fetch("https://choir-dio.test/api/health");
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as {
      ok: boolean;
      db_ok: boolean;
      r2_ok: boolean;
      pulse_text: string;
    };
    expect(health.ok).toBe(true);
    expect(health.db_ok).toBe(true);
    expect(health.r2_ok).toBe(true);
    expect(health.pulse_text).toBe(
      "4 parts rehearsed for Health Check · Soprano 1 · Alto 1 · Tenor 1 · Bass 1",
    );

    const homeRes = await SELF.fetch("https://choir-dio.test/api/home");
    expect(homeRes.status).toBe(200);
    const home = (await homeRes.json()) as HomeResponse;
    expect(home.service_set).toBeNull();
    expect(home.pulse.total_parts_rehearsed).toBe(0);
    expect(home.pulse.display_text).toBe(
      "0 parts rehearsed for This Sunday · Soprano 0 · Alto 0 · Tenor 0 · Bass 0",
    );

    const notFoundRes = await SELF.fetch("https://choir-dio.test/api/does-not-exist");
    expect(notFoundRes.status).toBe(404);
    expect(notFoundRes.headers.get("Content-Type")).toContain("application/json");
    expect(healthRes.headers.get("Cache-Control")).toBe("no-store");

    const stampedRes = await dispatch(
      createApp(),
      new Request("https://choir-dio.test/api/health"),
      makeTestEnv({ BUILD_SHA: "deadbeef1234567890" }),
    );
    expect(stampedRes.status).toBe(200);
    expect(stampedRes.headers.get("Cache-Control")).toBe("no-store");
    const stampedHealth = (await stampedRes.json()) as HealthResponse;
    expect(stampedHealth.ok).toBe(true);
    expect(stampedHealth.rev).toBe("deadbeef1234567890");
  });

  it("enforces bearer auth and BAML 422 validation on POST /api/admin/publish before atomic D1+R2 write", async () => {
    const app = createApp();

    const unauthRes = await dispatch(
      app,
      new Request("https://choir-dio.test/api/admin/publish", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(makeSamplePublishPayload()),
      }),
    );
    expect(unauthRes.status).toBe(401);

    const badTokenRes = await dispatch(
      app,
      new Request("https://choir-dio.test/api/admin/publish", {
        method: "POST",
        headers: {
          Authorization: "Bearer wrong-token",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(makeSamplePublishPayload()),
      }),
    );
    expect(badTokenRes.status).toBe(401);

    // Corrupt a measure duration in Old Hundredth so BAML validation fails
    const invalidSong: SongScore = structuredClone(oldHundredthScore);
    const firstSopranoNote = invalidSong.parts.Soprano[0];
    expect(firstSopranoNote).toBeDefined();
    if (firstSopranoNote) {
      firstSopranoNote.duration_beat = 0.25;
    }

    const invalidPayload: PublishPayload = {
      ...makeSamplePublishPayload(),
      songs: [oComeScore, invalidSong, ifYeLoveMeScore],
    };

    const invalidRes = await dispatch(
      app,
      new Request("https://choir-dio.test/api/admin/publish", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${ADMIN_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(invalidPayload),
      }),
    );
    expect(invalidRes.status).toBe(422);
    const reportBody = (await invalidRes.json()) as {
      is_valid: boolean;
      error_count: number;
      issues: Array<{ code: string }>;
      failed_songs: Array<{ slug: string }>;
    };
    expect(reportBody.is_valid).toBe(false);
    expect(reportBody.error_count).toBeGreaterThan(0);
    expect(reportBody.failed_songs[0]?.slug).toBe(oldHundredthScore.slug);

    // Confirm nothing leaked to D1 or R2 when validation failed
    const songsAfterFail = await dispatch(app, new Request("https://choir-dio.test/api/songs"));
    const emptySearch = (await songsAfterFail.json()) as SongSearchResponse;
    expect(emptySearch.songs).toHaveLength(0);
    expect(await baseBindings.BUCKET.head(`songs/${oComeScore.slug}/v1.json`)).toBeNull();

    // Valid publish succeeds atomically
    const published = await publishGoldenFixtureSet(app);
    expect(published.ok).toBe(true);
    expect(published.songs_published).toHaveLength(3);
    expect(published.songs_published[0]?.r2_key).toBe(`songs/${oComeScore.slug}/v1.json`);
    expect(published.songs_published[0]?.version).toBe(1);

    const r2Obj = await baseBindings.BUCKET.head(`songs/${oComeScore.slug}/v1.json`);
    expect(r2Obj).not.toBeNull();
    expect(r2Obj?.httpMetadata?.cacheControl).toBe("public, max-age=31536000, immutable");

    // Republish increments version cleanly to v2
    const republished = await publishGoldenFixtureSet(app);
    expect(republished.songs_published[0]?.version).toBe(2);
    expect(republished.songs_published[0]?.r2_key).toBe(`songs/${oComeScore.slug}/v2.json`);
  });

  it("serves Home in liturgical order, BAML archive search, edge-cached SongDetail, and /samples/* R2 fallback", async () => {
    const app = createApp();
    await publishGoldenFixtureSet(app);

    const homeRes = await dispatch(app, new Request("https://choir-dio.test/api/home"));
    expect(homeRes.status).toBe(200);
    const home = (await homeRes.json()) as HomeResponse;
    expect(home.service_set?.slug).toBe("advent-2");
    expect(
      home.service_set?.songs.map((s) => `${s.sort_order}:${s.liturgical_role}:${s.song_slug}`),
    ).toEqual([
      `1:Procession:${oComeScore.slug}`,
      `2:Gradual:${oldHundredthScore.slug}`,
      `3:Offertory Anthem:${ifYeLoveMeScore.slug}`,
    ]);

    const searchTallisRes = await dispatch(
      app,
      new Request("https://choir-dio.test/api/songs?q=tallis"),
    );
    const searchTallis = (await searchTallisRes.json()) as SongSearchResponse;
    expect(searchTallis.songs.map((s) => s.slug)).toEqual([ifYeLoveMeScore.slug]);

    const searchMultiTokenRes = await dispatch(
      app,
      new Request("https://choir-dio.test/api/songs?q=tallis%20love"),
    );
    const searchMultiToken = (await searchMultiTokenRes.json()) as SongSearchResponse;
    expect(searchMultiToken.songs.map((s) => s.slug)).toEqual([ifYeLoveMeScore.slug]);

    const searchSubstrRes = await dispatch(
      app,
      new Request("https://choir-dio.test/api/songs?q=mmanuel"),
    );
    const searchSubstr = (await searchSubstrRes.json()) as SongSearchResponse;
    expect(searchSubstr.songs.map((s) => s.slug)).toEqual([oComeScore.slug]);

    const searchShortRes = await dispatch(
      app,
      new Request("https://choir-dio.test/api/songs?q=ye"),
    );
    const searchShort = (await searchShortRes.json()) as SongSearchResponse;
    expect(searchShort.songs.map((s) => s.slug)).toEqual([ifYeLoveMeScore.slug]);

    const searchAllRes = await dispatch(app, new Request("https://choir-dio.test/api/songs"));
    const searchAll = (await searchAllRes.json()) as SongSearchResponse;
    expect(searchAll.songs).toHaveLength(3);

    // Confirm /api/home populated edge Cache API shortcut
    const cacheStorage = (globalThis as { caches?: { default?: Cache } }).caches;
    const cachedHome = await cacheStorage?.default?.match(
      new Request("https://cache.choir-dio.internal/api/home/v2"),
    );
    expect(cachedHome).toBeDefined();

    // First GET /api/songs/:slug populates edge Cache API with immutable R2 key
    const detailRes1 = await dispatch(
      app,
      new Request(`https://choir-dio.test/api/songs/${oComeScore.slug}`),
    );
    expect(detailRes1.status).toBe(200);
    expect(detailRes1.headers.get("Cache-Control")).toBe(
      "public, max-age=300, stale-while-revalidate=3600",
    );
    const etag = detailRes1.headers.get("ETag");
    expect(etag).toBe(`"${oComeScore.slug}-v1-l1"`);
    const detailBody = (await detailRes1.json()) as SongDetailResponse;
    expect(detailBody.song.slug).toBe(oComeScore.slug);
    expect(detailBody.score.verses).toHaveLength(3);

    // Confirm immutable Cache API entry exists
    const cachedR2 = await cacheStorage?.default?.match(
      new Request(`https://cache.choir-dio.internal/songs/${oComeScore.slug}/v1.json`),
    );
    expect(cachedR2).toBeDefined();
    expect(cachedR2?.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");

    // Conditional 304 Not Modified via ETag
    const notModRes = await dispatch(
      app,
      new Request(`https://choir-dio.test/api/songs/${oComeScore.slug}`, {
        headers: { "If-None-Match": etag ?? "" },
      }),
    );
    expect(notModRes.status).toBe(304);

    // Even if R2 object is removed, warm immutable Cache API serves the versioned payload
    await baseBindings.BUCKET.delete(`songs/${oComeScore.slug}/v1.json`);
    const detailResCached = await dispatch(
      app,
      new Request(`https://choir-dio.test/api/songs/${oComeScore.slug}`),
    );
    expect(detailResCached.status).toBe(200);
    const cachedDetailBody = (await detailResCached.json()) as SongDetailResponse;
    expect(cachedDetailBody.score.title).toBe(oComeScore.title);

    // Confirm lyrics_enabled = 0 suppresses verses & phrase captions on GET /api/songs/:slug
    await baseBindings.DB.prepare("UPDATE songs SET lyrics_enabled = 0 WHERE slug = ?1")
      .bind(ifYeLoveMeScore.slug)
      .run();
    const suppressedRes = await dispatch(
      app,
      new Request(`https://choir-dio.test/api/songs/${ifYeLoveMeScore.slug}`),
    );
    expect(suppressedRes.status).toBe(200);
    expect(suppressedRes.headers.get("ETag")).toBe(`"${ifYeLoveMeScore.slug}-v1-l0"`);
    const suppressedBody = (await suppressedRes.json()) as SongDetailResponse;
    expect(suppressedBody.song.has_lyrics).toBe(false);
    expect(suppressedBody.score.lyrics_enabled).toBe(false);
    expect(suppressedBody.score.verses).toEqual([]);
    expect(suppressedBody.score.phrases.every((p) => p.caption === null)).toBe(true);

    // /samples/* served from R2 with ETag/Cache-Control, edge-cached, and falls back to ASSETS if absent from R2
    await baseBindings.BUCKET.put(
      "samples/piano/manifest.json",
      JSON.stringify({ timbre: "piano", format: "audio/mp4", samples: [] }),
      {
        httpMetadata: {
          contentType: "application/json; charset=utf-8",
        },
      },
    );
    const sampleRes = await dispatch(
      app,
      new Request("https://choir-dio.test/samples/piano/manifest.json"),
    );
    expect(sampleRes.status).toBe(200);
    expect(sampleRes.headers.get("Content-Type")).toContain("application/json");
    expect(sampleRes.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");
    const sampleEtag = sampleRes.headers.get("ETag");
    expect(sampleEtag).toBeTruthy();

    // Deleting from R2 proves edge caches.default shortcut serves subsequent /samples/* reads
    await baseBindings.BUCKET.delete("samples/piano/manifest.json");
    const sampleCachedRes = await dispatch(
      app,
      new Request("https://choir-dio.test/samples/piano/manifest.json"),
    );
    expect(sampleCachedRes.status).toBe(200);
    expect(sampleCachedRes.headers.get("Cache-Control")).toBe(
      "public, max-age=31536000, immutable",
    );

    const sample304 = await dispatch(
      app,
      new Request("https://choir-dio.test/samples/piano/manifest.json", {
        headers: { "If-None-Match": sampleEtag ?? "" },
      }),
    );
    expect(sample304.status).toBe(304);

    const fallbackEnv = makeTestEnv({
      ASSETS: {
        fetch: async () => new Response("asset-fallback-bytes", { status: 200 }),
      } as unknown as Fetcher,
    });
    // A HEAD or range request must not leave an empty or partial recording in the cache
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const assets = {
      fetch: async (r: Request) =>
        r.method === "HEAD"
          ? new Response(null, { headers: { "Content-Type": "audio/mp4" } })
          : r.headers.has("Range")
            ? new Response(bytes.slice(0, 1), {
                status: 206,
                headers: { "Content-Type": "audio/mp4" },
              })
            : new Response(bytes, { headers: { "Content-Type": "audio/mp4" } }),
    } as unknown as Fetcher;
    for (const [name, init] of [
      ["head", { method: "HEAD" }],
      ["range", { headers: { Range: "bytes=0-0" } }],
    ] as const) {
      const url = `https://choir-dio.test/samples/pad/${name}.m4a`;
      await dispatch(app, new Request(url, init), makeTestEnv({ ASSETS: assets }));
      const full = await dispatch(app, new Request(url), makeTestEnv({ ASSETS: assets }));
      expect((await full.arrayBuffer()).byteLength).toBe(4);
    }

    const fallbackSampleRes = await dispatch(
      app,
      new Request("https://choir-dio.test/samples/pad/C4.m4a"),
      fallbackEnv,
    );
    expect(fallbackSampleRes.status).toBe(200);
    expect(fallbackSampleRes.headers.get("Content-Type")).toBe("audio/mp4");
    expect(fallbackSampleRes.headers.get("Cache-Control")).toBe(
      "public, max-age=31536000, immutable",
    );
    expect(await fallbackSampleRes.text()).toBe("asset-fallback-bytes");
  });

  it("computes BAML recap, tracks personal-best deltas, and atomically increments pulse via waitUntil", async () => {
    const app = createApp();
    await publishGoldenFixtureSet(app);

    const run1Res = await dispatch(
      app,
      new Request("https://choir-dio.test/api/runs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          anon_client_id: "anon-tenor-1",
          song_slug: oComeScore.slug,
          part: PartName.Tenor,
          mic_enabled: true,
          tempo_scale: 1,
          phrase_scores: [
            {
              phrase_index: 0,
              section_name: "Verse",
              accuracy_pct: 90,
              voiced_frames: 20,
              in_pocket_frames: 18,
              mean_abs_cents: 12,
            },
            {
              phrase_index: 4,
              section_name: "Refrain",
              accuracy_pct: 60,
              voiced_frames: 20,
              in_pocket_frames: 12,
              mean_abs_cents: 35,
            },
          ],
        }),
      }),
    );
    expect(run1Res.status).toBe(201);
    const run1 = (await run1Res.json()) as RecordRunResponse;
    expect(run1.recap.accuracy_pct).toBe(75);
    expect(run1.recap.is_new_personal_best).toBe(true);
    expect(run1.recap.weakest_phrase_idx).toBe(4);
    expect(run1.recap.weakest_phrase_label).toBe("Refrain (Phrase 5)");
    expect(run1.recap.summary_line).toBe("75% (First recorded run)");

    // Second run with higher accuracy computes personal best delta
    const run2Res = await dispatch(
      app,
      new Request("https://choir-dio.test/api/runs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          anon_client_id: "anon-tenor-1",
          song_slug: oComeScore.slug,
          part: PartName.Tenor,
          mic_enabled: true,
          tempo_scale: 1,
          phrase_scores: [
            {
              phrase_index: 0,
              section_name: "Verse",
              accuracy_pct: 90,
              voiced_frames: 20,
              in_pocket_frames: 18,
              mean_abs_cents: 10,
            },
            {
              phrase_index: 4,
              section_name: "Refrain",
              accuracy_pct: 80,
              voiced_frames: 20,
              in_pocket_frames: 16,
              mean_abs_cents: 22,
            },
          ],
        }),
      }),
    );
    expect(run2Res.status).toBe(201);
    const run2 = (await run2Res.json()) as RecordRunResponse;
    expect(run2.recap.accuracy_pct).toBe(85);
    expect(run2.recap.previous_best_pct).toBe(75);
    expect(run2.recap.personal_best_delta).toBe(10);
    expect(run2.recap.is_new_personal_best).toBe(true);
    expect(run2.recap.summary_line).toBe("85% (+10% personal best)");

    // Mic-off run logs without overwriting accuracy PB
    const micOffRes = await dispatch(
      app,
      new Request("https://choir-dio.test/api/runs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          anon_client_id: "anon-tenor-1",
          song_slug: oComeScore.slug,
          part: PartName.Soprano,
          mic_enabled: false,
          tempo_scale: 0.85,
          phrase_scores: [],
        }),
      }),
    );
    expect(micOffRes.status).toBe(201);
    const micOff = (await micOffRes.json()) as RecordRunResponse;
    expect(micOff.recap.summary_line).toBe("Completed");

    // Verify background waitUntil pulse updates landed cleanly on Home
    const homeRes = await dispatch(app, new Request("https://choir-dio.test/api/home"));
    const home = (await homeRes.json()) as HomeResponse;
    expect(home.pulse.display_text).toBe(
      "3 parts rehearsed for Advent 2 · Soprano 1 · Alto 0 · Tenor 2 · Bass 0",
    );
  });

  it("verifies hot SQLite queries use indexes via EXPLAIN QUERY PLAN", async () => {
    const planChecks: Array<{ name: string; sql: string; binds: unknown[] }> = [
      {
        name: "home service_set",
        sql: `
          EXPLAIN QUERY PLAN
          SELECT ss.id, sss.sort_order, sss.liturgical_role, s.slug
          FROM service_sets ss
          LEFT JOIN service_set_songs sss ON sss.service_set_id = ss.id
          LEFT JOIN songs s ON s.id = sss.song_id
          WHERE ss.id = ${ACTIVE_SERVICE_SET_ID_SQL}
          ORDER BY sss.sort_order ASC
        `,
        binds: ["2026-12-13"],
      },
      {
        name: "home pulse",
        sql: `
          EXPLAIN QUERY PLAN
          SELECT spc.part, spc.practice_count
          FROM service_pulse_cache spc
          WHERE spc.service_set_id = ${ACTIVE_SERVICE_SET_ID_SQL}
        `,
        binds: ["2026-12-13"],
      },
      {
        name: "song detail by slug",
        sql: "EXPLAIN QUERY PLAN SELECT slug, title FROM songs WHERE slug = ?1 LIMIT 1",
        binds: ["o-come-o-come-emmanuel"],
      },
      {
        name: "songs FTS trigram search",
        sql: `
          EXPLAIN QUERY PLAN
          SELECT s.slug, s.title
          FROM songs_fts f
          JOIN songs s ON s.id = f.rowid
          WHERE songs_fts MATCH ?1
          LIMIT 200
        `,
        binds: ['"tallis"'],
      },
      {
        name: "songs title order",
        sql: "EXPLAIN QUERY PLAN SELECT slug, title FROM songs ORDER BY title ASC LIMIT 500",
        binds: [],
      },
      {
        name: "personal best anon lookup",
        sql: `
          EXPLAIN QUERY PLAN
          SELECT MAX(pr.accuracy_pct)
          FROM practice_runs pr
          WHERE pr.anon_client_id = ?1 AND pr.song_id = ?2 AND pr.part = ?3 AND pr.mic_enabled = 1 AND pr.accuracy_pct IS NOT NULL
        `,
        binds: ["anon-1", 1, "Tenor"],
      },
    ];

    for (const check of planChecks) {
      const { results } = await baseBindings.DB.prepare(check.sql)
        .bind(...check.binds)
        .all<{ detail: string }>();
      const planText = results.map((r) => r.detail).join(" | ");
      expect(planText, `${check.name}: ${planText}`).toMatch(/USING|VIRTUAL TABLE/);
      expect(planText, `${check.name}: ${planText}`).not.toContain("USE TEMP B-TREE FOR ORDER BY");
      expect(planText, `${check.name}: ${planText}`).not.toContain("SCAN practice_runs");
      expect(planText, `${check.name}: ${planText}`).not.toContain("SCAN service_sets");
    }
  });

  it("automatically rolls 'This Sunday' forward by parish service_date and attributes pulse to the active set", async () => {
    let clock = new Date("2026-12-13T17:30:00Z"); // Sun Dec 13, 09:30 PST
    const app = createApp({ now: () => clock });
    const workerEnv = makeTestEnv({
      SERVICE_TIMEZONE: "America/Los_Angeles",
      SERVICE_ROLLOVER_HOUR: "18",
    });

    const publishSet = async (payload: PublishPayload) => {
      const res = await dispatch(
        app,
        new Request("https://choir-dio.test/api/admin/publish", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${ADMIN_TOKEN}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(payload),
        }),
        workerEnv,
      );
      expect(res.status).toBe(200);
    };

    // Publish Advent 3 (current) plus upcoming Advent 4 and Christmas Eve scheduled ahead (make_current=false)
    await publishSet({
      service_slug: "advent-3",
      service_label: "Advent 3",
      service_date: "2026-12-13",
      make_current: true,
      songs: [oComeScore],
      entries: [{ song_slug: oComeScore.slug, sort_order: 1, liturgical_role: "Hymn #7" }],
    });
    await publishSet({
      service_slug: "advent-4",
      service_label: "Advent 4",
      service_date: "2026-12-20",
      make_current: false,
      songs: [oldHundredthScore],
      entries: [{ song_slug: oldHundredthScore.slug, sort_order: 1, liturgical_role: "Doxology" }],
    });
    await publishSet({
      service_slug: "christmas-eve",
      service_label: "Christmas Eve",
      service_date: "2026-12-24",
      make_current: false,
      songs: [ifYeLoveMeScore],
      entries: [{ song_slug: ifYeLoveMeScore.slug, sort_order: 1, liturgical_role: "Anthem" }],
    });

    // 1. Sunday Dec 13 at 09:30 PST -> Advent 3 (populates HOME_CACHE_URL with X-Effective-Date: 2026-12-13)
    const sunMorning = (await (
      await dispatch(app, new Request("https://choir-dio.test/api/home"), workerEnv)
    ).json()) as HomeResponse;
    expect(sunMorning.service_set?.slug).toBe("advent-3");
    expect(sunMorning.service_set?.service_date).toBe("2026-12-13");
    expect(sunMorning.service_set?.is_current).toBe(true);

    // 2. Sunday Dec 13 at 18:00 PST -> instantly bypasses stale cache & rolls to Advent 4 (2026-12-20)
    clock = new Date("2026-12-14T02:00:00Z");
    const sunEvening = (await (
      await dispatch(app, new Request("https://choir-dio.test/api/home"), workerEnv)
    ).json()) as HomeResponse;
    expect(sunEvening.service_set?.slug).toBe("advent-4");
    expect(sunEvening.service_set?.service_date).toBe("2026-12-20");
    expect(sunEvening.service_set?.is_current).toBe(true);
    expect(sunEvening.pulse.total_parts_rehearsed).toBe(0);

    // 3. Practice run without explicit service_slug credits the rolled-over Advent 4 pulse
    const runRes = await dispatch(
      app,
      new Request("https://choir-dio.test/api/runs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          anon_client_id: "rollover-singer-1",
          song_slug: oldHundredthScore.slug,
          part: PartName.Tenor,
          mic_enabled: false,
          tempo_scale: 1,
          pitch_samples: [],
        }),
      }),
      workerEnv,
    );
    expect(runRes.status).toBe(201);

    const afterRun = (await (
      await dispatch(app, new Request("https://choir-dio.test/api/home"), workerEnv)
    ).json()) as HomeResponse;
    expect(afterRun.service_set?.slug).toBe("advent-4");
    expect(afterRun.pulse.total_parts_rehearsed).toBe(1);

    // 4. Thursday Dec 24 at 20:30 PST (Christmas Eve evening service) -> stays on christmas-eve
    clock = new Date("2026-12-25T04:30:00Z");
    const xmasEve = (await (
      await dispatch(app, new Request("https://choir-dio.test/api/home"), workerEnv)
    ).json()) as HomeResponse;
    expect(xmasEve.service_set?.slug).toBe("christmas-eve");

    // 5. After all scheduled services have passed (Dec 28) -> falls back gracefully (never null)
    clock = new Date("2026-12-28T18:00:00Z");
    const pastFallback = (await (
      await dispatch(app, new Request("https://choir-dio.test/api/home"), workerEnv)
    ).json()) as HomeResponse;
    expect(pastFallback.service_set).not.toBeNull();
  });
});
