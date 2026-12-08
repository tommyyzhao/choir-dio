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
  type ClaimRunsResponse,
  type HomeResponse,
  type MeResponse,
  PartName,
  type PublishPayload,
  type RecordRunResponse,
  type SongDetailResponse,
  type SongScore,
  type SongSearchResponse,
} from "../../src/shared/baml.js";
import { createApp, type WorkerAppDeps } from "../../src/worker/app.js";
import { MemoryConsoleEmailSender, ResendEmailSender } from "../../src/worker/auth.js";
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
    GOOGLE_CLIENT_ID: "google-client-id-123",
    GOOGLE_CLIENT_SECRET: "google-client-secret-456",
    ...overrides,
  };
}

function extractCookies(headers: Headers): string {
  const rawList =
    typeof (headers as { getSetCookie?: () => string[] }).getSetCookie === "function"
      ? (headers as { getSetCookie: () => string[] }).getSetCookie()
      : [headers.get("Set-Cookie") ?? ""].filter(Boolean);

  return rawList
    .map((entry) => entry.split(";")[0]?.trim() ?? "")
    .filter(Boolean)
    .join("; ");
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
      baml_workerd: boolean;
      db_ok: boolean;
      r2_ok: boolean;
      pulse_text: string;
    };
    expect(health.ok).toBe(true);
    expect(health.baml_workerd).toBe(true);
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

  it("handles Email OTP salted SHA-256 auth, attempt cap, rate limits, /api/me, and idempotent claim merge", async () => {
    const emailSender = new MemoryConsoleEmailSender();
    const deps: WorkerAppDeps = { emailSender };
    const app = createApp(deps);
    await publishGoldenFixtureSet(app);

    // Anonymous /api/me returns 200 unauthenticated; mutations return 401
    const anonMeRes = await dispatch(app, new Request("https://choir-dio.test/api/me"));
    expect(anonMeRes.status).toBe(200);
    const anonMe = (await anonMeRes.json()) as MeResponse;
    expect(anonMe.authenticated).toBe(false);
    expect(anonMe.user).toBeNull();

    const unauthPatch = await dispatch(
      app,
      new Request("https://choir-dio.test/api/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ preferred_part: PartName.Alto }),
      }),
    );
    expect(unauthPatch.status).toBe(401);

    // Record an anonymous run on the server first
    const anonClientId = "anon-claim-user-99";
    await dispatch(
      app,
      new Request("https://choir-dio.test/api/runs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          anon_client_id: anonClientId,
          song_slug: oComeScore.slug,
          part: PartName.Alto,
          mic_enabled: true,
          tempo_scale: 1,
          phrase_scores: [
            {
              phrase_index: 0,
              section_name: "Verse",
              accuracy_pct: 80,
              voiced_frames: 10,
              in_pocket_frames: 8,
              mean_abs_cents: 18,
            },
          ],
        }),
      }),
    );

    // Start Email OTP & verify dev_code is omitted on public prod host / when RESEND_API_KEY set
    const prodStartRes = await dispatch(
      app,
      new Request("https://choir-dio.app/api/auth/email/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "singer@example.org" }),
      }),
    );
    expect(prodStartRes.status).toBe(200);
    const prodStart = (await prodStartRes.json()) as { ok: boolean; dev_code?: string };
    expect(prodStart.ok).toBe(true);
    expect(prodStart.dev_code).toBeUndefined();
    expect(emailSender.sent).toHaveLength(1);

    // Localhost start includes dev_code & verify attempt cap (5 wrong -> 429)
    const localStartRes = await dispatch(
      app,
      new Request("http://127.0.0.1:8787/api/auth/email/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "singer@example.org" }),
      }),
    );
    expect(localStartRes.status).toBe(200);
    const localStart = (await localStartRes.json()) as { ok: boolean; dev_code?: string };
    expect(localStart.dev_code).toMatch(/^\d{6}$/);

    // 5 failed attempts -> 401, 6th -> 429
    for (let i = 0; i < 5; i++) {
      const badVerify = await dispatch(
        app,
        new Request("https://choir-dio.test/api/auth/email/verify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: "singer@example.org", code: "000000" }),
        }),
      );
      expect(badVerify.status).toBe(401);
    }
    const lockedVerify = await dispatch(
      app,
      new Request("https://choir-dio.test/api/auth/email/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "singer@example.org", code: localStart.dev_code }),
      }),
    );
    expect(lockedVerify.status).toBe(429);

    // 3rd OTP request succeeds; 4th within 10 minutes hits rate limit (429)
    const thirdStartRes = await dispatch(
      app,
      new Request("https://choir-dio.test/api/auth/email/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "singer@example.org" }),
      }),
    );
    expect(thirdStartRes.status).toBe(200);
    const thirdStart = (await thirdStartRes.json()) as { dev_code?: string };
    expect(thirdStart.dev_code).toMatch(/^\d{6}$/);

    const rateLimitedRes = await dispatch(
      app,
      new Request("https://choir-dio.test/api/auth/email/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "singer@example.org" }),
      }),
    );
    expect(rateLimitedRes.status).toBe(429);
    expect(rateLimitedRes.headers.get("Retry-After")).toBe("60");

    // Verify valid 3rd code -> HttpOnly; Secure; SameSite=Lax cookie
    const verifyRes = await dispatch(
      app,
      new Request("https://choir-dio.test/api/auth/email/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "singer@example.org",
          code: thirdStart.dev_code,
        }),
      }),
    );
    expect(verifyRes.status).toBe(200);
    const setCookieHeader = verifyRes.headers.get("Set-Cookie") ?? "";
    expect(setCookieHeader).toContain("choir_session=");
    expect(setCookieHeader).toContain("HttpOnly");
    expect(setCookieHeader).toContain("Secure");
    expect(setCookieHeader).toContain("SameSite=Lax");
    const sessionCookie = extractCookies(verifyRes.headers);

    // OTP replay fails
    const replayRes = await dispatch(
      app,
      new Request("https://choir-dio.test/api/auth/email/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "singer@example.org",
          code: thirdStart.dev_code,
        }),
      }),
    );
    expect(replayRes.status).toBe(401);

    // PATCH /api/me updates preferred_part and display_name
    const patchRes = await dispatch(
      app,
      new Request("https://choir-dio.test/api/me", {
        method: "PATCH",
        headers: {
          Cookie: sessionCookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          preferred_part: PartName.Alto,
          display_name: "Ada Choir",
        }),
      }),
    );
    expect(patchRes.status).toBe(200);

    // Idempotent POST /api/me/claim merges server anon runs + localStorage offline runs once
    const claimPayload = {
      anon_client_id: anonClientId,
      runs: [
        {
          song_slug: oldHundredthScore.slug,
          part: PartName.Alto,
          mic_enabled: true,
          accuracy_pct: 92,
          tempo_scale: 1,
          completed_at: "2026-12-04T10:00:00.000Z",
          phrase_scores: [
            {
              phrase_index: 0,
              section_name: "Verse",
              accuracy_pct: 92,
              voiced_frames: 25,
              in_pocket_frames: 23,
              mean_abs_cents: 11,
            },
          ],
        },
      ],
    };

    const claim1Res = await dispatch(
      app,
      new Request("https://choir-dio.test/api/me/claim", {
        method: "POST",
        headers: {
          Cookie: sessionCookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(claimPayload),
      }),
    );
    expect(claim1Res.status).toBe(200);
    const claim1 = (await claim1Res.json()) as ClaimRunsResponse;
    expect(claim1.claimed_count).toBe(1);
    expect(claim1.imported_count).toBe(1);

    // Second identical claim is completely idempotent
    const claim2Res = await dispatch(
      app,
      new Request("https://choir-dio.test/api/me/claim", {
        method: "POST",
        headers: {
          Cookie: sessionCookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(claimPayload),
      }),
    );
    expect(claim2Res.status).toBe(200);
    const claim2 = (await claim2Res.json()) as ClaimRunsResponse;
    expect(claim2.claimed_count).toBe(0);
    expect(claim2.imported_count).toBe(0);

    // GET /api/me returns profile, runs, and personal bests
    const meRes = await dispatch(
      app,
      new Request("https://choir-dio.test/api/me", {
        headers: { Cookie: sessionCookie },
      }),
    );
    expect(meRes.status).toBe(200);
    const me = (await meRes.json()) as MeResponse;
    expect(me.authenticated).toBe(true);
    expect(me.user?.display_name).toBe("Ada Choir");
    expect(me.user?.preferred_part).toBe(PartName.Alto);
    expect(me.runs).toHaveLength(2);
    expect(me.personal_bests).toHaveLength(2);

    // Logout clears session cookie & invalidates token in D1
    const logoutRes = await dispatch(
      app,
      new Request("https://choir-dio.test/api/auth/logout", {
        method: "POST",
        headers: { Cookie: sessionCookie },
      }),
    );
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.headers.get("Set-Cookie")).toContain("Max-Age=0");

    const postLogoutMeRes = await dispatch(
      app,
      new Request("https://choir-dio.test/api/me", {
        headers: { Cookie: sessionCookie },
      }),
    );
    const postLogoutMe = (await postLogoutMeRes.json()) as MeResponse;
    expect(postLogoutMe.authenticated).toBe(false);
  });

  it("supports Resend REST EmailSender adapter cleanly when RESEND_API_KEY is configured", async () => {
    const calls: Array<{ url: string; auth: string | null; body: unknown }> = [];
    const resend = new ResendEmailSender({
      apiKey: "re_test_key",
      from: "Choir <choir@example.org>",
      fetchImpl: async (input, init) => {
        const headers = new Headers(init?.headers);
        calls.push({
          url: String(input),
          auth: headers.get("Authorization"),
          body: JSON.parse(String(init?.body ?? "{}")),
        });
        return new Response(JSON.stringify({ id: "email_123" }), { status: 200 });
      },
    });

    await resend.send({
      to: "tenor@example.org",
      subject: "Code",
      text: "123456",
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://api.resend.com/emails");
    expect(calls[0]?.auth).toBe("Bearer re_test_key");
  });

  it("executes native Google OAuth 2.0 PKCE flow with D1 oauth_states and CSRF cookie binding", async () => {
    let seenCodeVerifier = "";
    const app = createApp({
      oauthFetch: async (input, init) => {
        const url = String(input);
        if (url === "https://oauth2.googleapis.com/token") {
          const params = new URLSearchParams(String(init?.body ?? ""));
          seenCodeVerifier = params.get("code_verifier") ?? "";
          return new Response(JSON.stringify({ access_token: "goog-access-token" }), {
            status: 200,
          });
        }
        if (url === "https://openidconnect.googleapis.com/v1/userinfo") {
          return new Response(
            JSON.stringify({
              sub: "google-sub-777",
              email: "soprano@example.org",
              email_verified: true,
              name: "Clara Soprano",
            }),
            { status: 200 },
          );
        }
        return new Response("unexpected", { status: 500 });
      },
    });

    const startRes = await dispatch(
      app,
      new Request("https://choir-dio.test/api/auth/google?redirect_to=/song/old-hundredth"),
    );
    expect(startRes.status).toBe(302);
    const location = startRes.headers.get("Location");
    expect(location).toBeTruthy();
    const googleUrl = new URL(location ?? "https://invalid");
    expect(googleUrl.origin).toBe("https://accounts.google.com");
    expect(googleUrl.searchParams.get("code_challenge_method")).toBe("S256");
    const state = googleUrl.searchParams.get("state") ?? "";
    const codeChallenge = googleUrl.searchParams.get("code_challenge") ?? "";
    expect(state.length).toBeGreaterThan(10);
    expect(codeChallenge.length).toBeGreaterThan(20);
    const stateCookie = extractCookies(startRes.headers);
    expect(stateCookie).toContain("choir_oauth_state=");

    // Missing cookie rejects callback (CSRF guard)
    const missingCookieRes = await dispatch(
      app,
      new Request(
        `https://choir-dio.test/api/auth/google/callback?code=auth-code-1&state=${encodeURIComponent(state)}`,
      ),
    );
    expect(missingCookieRes.status).toBe(400);

    // Valid callback exchanges PKCE verifier, creates session, and redirects cleanly
    const cbRes = await dispatch(
      app,
      new Request(
        `https://choir-dio.test/api/auth/google/callback?code=auth-code-1&state=${encodeURIComponent(state)}`,
        { headers: { Cookie: stateCookie } },
      ),
    );
    expect(cbRes.status).toBe(302);
    expect(cbRes.headers.get("Location")).toBe("/song/old-hundredth");
    expect(seenCodeVerifier.length).toBeGreaterThanOrEqual(43);

    const sessionCookie = extractCookies(cbRes.headers);
    expect(sessionCookie).toContain("choir_session=");

    // Replaying consumed state fails
    const replayCbRes = await dispatch(
      app,
      new Request(
        `https://choir-dio.test/api/auth/google/callback?code=auth-code-1&state=${encodeURIComponent(state)}`,
        { headers: { Cookie: stateCookie } },
      ),
    );
    expect(replayCbRes.status).toBe(400);

    const meRes = await dispatch(
      app,
      new Request("https://choir-dio.test/api/me", {
        headers: { Cookie: sessionCookie },
      }),
    );
    const me = (await meRes.json()) as MeResponse;
    expect(me.authenticated).toBe(true);
    expect(me.user?.email).toBe("soprano@example.org");
    expect(me.user?.display_name).toBe("Clara Soprano");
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
        name: "personal best user lookup",
        sql: `
          EXPLAIN QUERY PLAN
          SELECT MAX(pr.accuracy_pct)
          FROM practice_runs pr
          WHERE pr.user_id = ?1 AND pr.song_id = ?2 AND pr.part = ?3 AND pr.mic_enabled = 1 AND pr.accuracy_pct IS NOT NULL
        `,
        binds: [1, 1, "Tenor"],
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
      {
        name: "me user runs history",
        sql: `
          EXPLAIN QUERY PLAN
          SELECT pr.id, s.slug, s.title, pr.part, pr.mic_enabled, pr.accuracy_pct, pr.weakest_phrase_idx, pr.tempo_scale, pr.completed_at
          FROM practice_runs pr
          JOIN songs s ON s.id = pr.song_id
          WHERE pr.user_id = ?1
          ORDER BY pr.completed_at DESC, pr.id DESC
          LIMIT 200
        `,
        binds: [1],
      },
      {
        name: "session user join",
        sql: `
          EXPLAIN QUERY PLAN
          SELECT u.id, u.email
          FROM sessions s
          JOIN users u ON u.id = s.user_id
          WHERE s.token_hash = ?1 AND s.expires_at > ?2
          LIMIT 1
        `,
        binds: ["hash", "2026-01-01T00:00:00Z"],
      },
      {
        name: "active email otp lookup",
        sql: `
          EXPLAIN QUERY PLAN
          SELECT id, code_hash, consumed_at
          FROM email_otps
          WHERE email = ?1
          ORDER BY created_at DESC, id DESC
          LIMIT 1
        `,
        binds: ["singer@example.org"],
      },
      {
        name: "google user lookup by sub",
        sql: "EXPLAIN QUERY PLAN SELECT id, email FROM users WHERE google_sub = ?1 LIMIT 1",
        binds: ["sub-1"],
      },
      {
        name: "google user lookup by email",
        sql: "EXPLAIN QUERY PLAN SELECT id, email FROM users WHERE email = ?1 LIMIT 1",
        binds: ["singer@example.org"],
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
      expect(planText, `${check.name}: ${planText}`).not.toContain("SCAN email_otps");
      expect(planText, `${check.name}: ${planText}`).not.toContain("SCAN service_sets");
      expect(planText, `${check.name}: ${planText}`).not.toContain("SCAN users");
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
